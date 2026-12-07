import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/clientIp";
import { hitRateLimit } from "@/lib/rateLimit";
import { parseCspReports } from "@/lib/cspReport";

// Receives CSP violation reports (SEC-01 report-only phase). Browsers send them without a session, so this route is deliberately outside the
// identity gate; in exchange it accepts nothing but a small body, is rate limited per client, stores nothing, and logs only short, cleaned fields
// (URLs reduced to origin + path, never a query string or fragment). The answer is always 204: a reporter learns nothing.
const MAX_BYTES = 16 * 1024;
const done = () => new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });

export async function POST(req: NextRequest) {
  const limited = await hitRateLimit(`csp-report:${clientIp(req)}`, 60, 60);
  if (!limited.allowed) return done();
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BYTES) return done();
  const raw = await req.text();
  if (raw.length > MAX_BYTES) return done();
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return done();
  }
  for (const r of parseCspReports(body)) console.warn(`[csp:violation] ${JSON.stringify(r)}`);
  return done();
}
