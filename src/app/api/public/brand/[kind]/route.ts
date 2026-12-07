import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { isBrandAssetKind } from "@/lib/branding/assets";
import { hitRateLimit } from "@/lib/rateLimit";
import { clientIp } from "@/lib/clientIp";

/**
 * A branding image, for the login page and the shell. Public, so it serves only the four known kinds, always as the
 * image type it was verified to be at upload, and with headers that stop a browser treating it as anything else.
 */

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/x-icon": "ico" };

const notFound = () => new NextResponse("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

export async function GET(req: NextRequest, { params }: { params: Promise<{ kind: string }> }) {
  const { kind } = await params;
  if (!isBrandAssetKind(kind)) return notFound();

  const limit = await hitRateLimit(`public-brand:${clientIp(req)}`, 600, 60);
  if (!limit.allowed) return new NextResponse("Too many requests", { status: 429, headers: { "Retry-After": "60" } });

  const asset = await prisma.brandAsset.findUnique({ where: { kind } });
  if (!asset) return notFound();

  const etag = `"${asset.sha256}"`;
  // The URL carries the content hash (?v=), so a URL that matches the current bytes can be cached for a year; any other
  // URL (a stale or hand-typed one) revalidates.
  const exact = req.nextUrl.searchParams.get("v") === asset.sha256.slice(0, 12);
  const headers = {
    "Content-Type": asset.mime,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Disposition": `inline; filename="${kind}.${EXT[asset.mime] ?? "bin"}"`,
    "Cache-Control": exact ? "public, max-age=31536000, immutable" : "public, max-age=300, must-revalidate",
    ETag: etag,
  };
  if (req.headers.get("if-none-match") === etag) return new NextResponse(null, { status: 304, headers });
  return new NextResponse(Buffer.from(asset.data), { status: 200, headers: { ...headers, "Content-Length": String(asset.data.length) } });
}
