import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { AUTH_CONFIG_DEFS, readAuthConfig, readSavedAuthConfig } from "@/lib/config/authConfig";
import { BRAND_ASSET_KINDS, BRAND_ASSET_RULES, isBrandAssetKind, type BrandAssetKind } from "@/lib/branding/assets";
import { brandAssetUrl } from "@/lib/branding/cache";
import { effectiveMascotMb, uploadMaxBytes } from "@/lib/branding/mascotCap";
import { MASCOT_MAX_MB, mascotMaxBytes } from "@/lib/branding/limits";
import { saveBranding, type BrandingUpload } from "@/lib/branding/save";

/** Admin-only (manage_settings). Reads and writes branding; nothing else about authentication is reachable here. */

// The mascot may be up to the cap ceiling (an administrator setting); the other four images are ~2.2 MB at their limits.
const MAX_BODY_BYTES = mascotMaxBytes(MASCOT_MAX_MB.max) + 4 * 1024 * 1024;
const forbidden = () => NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });

const brandingKeys = AUTH_CONFIG_DEFS.filter((d) => d.key.startsWith("branding.")).map((d) => d.key);

export async function GET() {
  if (!(await requirePermission("manage_settings"))) return forbidden();
  const [config, saved, assets] = await Promise.all([
    readAuthConfig(),
    readSavedAuthConfig(),
    prisma.brandAsset.findMany({ select: { kind: true, mime: true, width: true, height: true, byteSize: true, sha256: true } }),
  ]);
  const values = Object.fromEntries(brandingKeys.map((k) => [k, (config as Record<string, unknown>)[k]]));
  const defaults = Object.fromEntries(AUTH_CONFIG_DEFS.filter((d) => d.key.startsWith("branding.")).map((d) => [d.key, d.default]));
  return NextResponse.json(
    {
      success: true,
      values,
      defaults,
      saved: Object.fromEntries(brandingKeys.map((k) => [k, k in saved])),
      assets: assets.map((a) => ({ kind: a.kind, mime: a.mime, width: a.width, height: a.height, bytes: a.byteSize, url: brandAssetUrl(a.kind, a.sha256) })),
      rules: Object.fromEntries(BRAND_ASSET_KINDS.map((k) => [k, { maxBytes: uploadMaxBytes(k, config["branding.mascot_max_mb"]), mimes: BRAND_ASSET_RULES[k].mimes }])),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: NextRequest) {
  const user = await requirePermission("manage_settings");
  if (!user) return forbidden();

  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    return NextResponse.json({ success: false, message: "The upload is too large." }, { status: 413 });
  }
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }

  let patch: Record<string, unknown> = {};
  let remove: BrandAssetKind[] = [];
  try {
    const rawFields = form.get("fields");
    if (typeof rawFields === "string" && rawFields) patch = JSON.parse(rawFields);
    const rawRemove = form.get("remove");
    const list = typeof rawRemove === "string" && rawRemove ? JSON.parse(rawRemove) : [];
    if (!patch || typeof patch !== "object" || Array.isArray(patch) || !Array.isArray(list)) throw new Error("shape");
    if (!list.every((k: unknown) => typeof k === "string" && isBrandAssetKind(k))) throw new Error("kind");
    remove = list as BrandAssetKind[];
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }

  const savedMb = (await readAuthConfig())["branding.mascot_max_mb"];
  const mascotMb = effectiveMascotMb(patch["branding.mascot_max_mb"], savedMb);
  const uploads: Partial<Record<BrandAssetKind, BrandingUpload>> = {};
  const errors: Record<string, string> = {};
  for (const kind of BRAND_ASSET_KINDS) {
    const file = form.get(kind);
    if (!(file instanceof File) || file.size === 0) continue;
    // Checked before the bytes are read, so an oversized file is refused without being buffered.
    const maxBytes = uploadMaxBytes(kind, mascotMb);
    if (file.size > maxBytes) {
      errors[kind] = `${BRAND_ASSET_RULES[kind].label}: the file is ${(file.size / 1024).toFixed(0)} KB; the limit is ${maxBytes / 1024} KB.`;
      continue;
    }
    uploads[kind] = { bytes: new Uint8Array(await file.arrayBuffer()), mime: file.type };
  }
  if (Object.keys(errors).length > 0) {
    return NextResponse.json({ success: false, message: "Some files cannot be used.", errors }, { status: 422 });
  }

  const result = await saveBranding({ actorId: user.id, patch, uploads, remove });
  if (!result.ok) {
    return NextResponse.json({ success: false, message: "Nothing was saved. Fix the highlighted fields.", errors: result.errors }, { status: 422 });
  }
  return NextResponse.json({ success: true, changed: result.changed });
}
