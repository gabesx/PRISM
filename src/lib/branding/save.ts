import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { invalidateSettingsSnapshot } from "@/lib/settings";
import { planAuthConfigChange, writeAuthConfigChanges } from "@/lib/config/authConfig";
import { recordSecurityEvent } from "@/lib/audit/security";
import { BRAND_ASSET_KINDS, type BrandAssetKind } from "@/lib/branding/assets";
import { normalizeBrandAsset, type NormalizedAsset } from "@/lib/branding/normalize";
import { invalidateBrandAssetCache } from "@/lib/branding/cache";
import { effectiveMascotMb, uploadMaxBytes } from "@/lib/branding/mascotCap";

export type BrandingUpload = { bytes: Uint8Array; mime: string };

export type SaveBrandingResult =
  | { ok: true; changed: string[] }
  | { ok: false; status: 422; errors: Record<string, string> };

type AssetMeta = { sha256: string; mime: string; bytes: number; width: number; height: number };

/**
 * Save everything on the branding page in one transaction: the text/colour settings, the uploaded images and the
 * removals, with one security audit row. Everything is validated first, so a bad file or value saves nothing — the
 * admin never ends up with half a change. Only `branding.*` settings are accepted here; this is not a way into any
 * other configuration.
 */
export async function saveBranding(input: {
  actorId: number;
  patch: Record<string, unknown>;
  uploads: Partial<Record<BrandAssetKind, BrandingUpload>>;
  remove: BrandAssetKind[];
}): Promise<SaveBrandingResult> {
  const errors: Record<string, string> = {};

  for (const key of Object.keys(input.patch)) {
    if (!key.startsWith("branding.")) errors[key] = "Not a branding setting.";
  }
  const planned = await planAuthConfigChange(input.patch);
  if (!planned.ok) Object.assign(errors, planned.errors);
  const mascotMb = effectiveMascotMb(input.patch["branding.mascot_max_mb"], planned.ok ? planned.plan.current["branding.mascot_max_mb"] : 5);

  // Each upload is validated, then re-encoded from its pixels (metadata dropped); what is stored is the re-encoded file.
  const checked: Partial<Record<BrandAssetKind, NormalizedAsset>> = {};
  for (const kind of BRAND_ASSET_KINDS) {
    const up = input.uploads[kind];
    if (!up) continue;
    if (input.remove.includes(kind)) {
      errors[kind] = "Cannot upload and remove the same image.";
      continue;
    }
    const res = await normalizeBrandAsset(kind, up.bytes, up.mime, uploadMaxBytes(kind, mascotMb));
    if (res.ok) checked[kind] = res;
    else errors[kind] = res.message;
  }
  if (Object.keys(errors).length > 0 || !planned.ok) return { ok: false, status: 422, errors };

  const removals = input.remove.filter((k) => !(k in checked));
  const beforeRows = await prisma.brandAsset.findMany({ select: { kind: true, mime: true, byteSize: true, width: true, height: true, sha256: true } });
  const before = new Map<string, AssetMeta>(beforeRows.map((r) => [r.kind, { sha256: r.sha256, mime: r.mime, bytes: r.byteSize, width: r.width, height: r.height }]));

  const assetBefore: Record<string, unknown> = {};
  const assetAfter: Record<string, unknown> = {};
  for (const kind of BRAND_ASSET_KINDS) {
    const c = checked[kind];
    if (c) {
      assetBefore[kind] = before.get(kind) ?? null;
      assetAfter[kind] = { sha256: c.sha256, mime: c.mime, bytes: c.byteSize, width: c.width, height: c.height };
    } else if (removals.includes(kind) && before.has(kind)) {
      assetBefore[kind] = before.get(kind);
      assetAfter[kind] = null;
    }
  }
  const settingChanges = planned.plan.changes.map(([k]) => k);
  const assetChanges = Object.keys(assetAfter);
  if (settingChanges.length === 0 && assetChanges.length === 0) return { ok: true, changed: [] };

  await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    if (settingChanges.length > 0) await writeAuthConfigChanges(tx, input.actorId, planned.plan);
    for (const kind of assetChanges) {
      const c = checked[kind as BrandAssetKind];
      if (c) {
        const data = Buffer.from(c.bytes);
        const row = { mime: c.mime, width: c.width, height: c.height, byteSize: c.byteSize, sha256: c.sha256, data, updatedBy: input.actorId, updatedAt: new Date() };
        await tx.brandAsset.upsert({ where: { kind }, update: row, create: { kind, ...row } });
      } else {
        await tx.brandAsset.deleteMany({ where: { kind } });
      }
    }
    if (assetChanges.length > 0) {
      await recordSecurityEvent(
        { actorId: input.actorId, action: "branding.changed", resourceType: "brand_asset", resourceId: assetChanges.join(","), before: assetBefore, after: assetAfter },
        tx
      );
    }
  });
  invalidateSettingsSnapshot();
  invalidateBrandAssetCache();
  return { ok: true, changed: [...settingChanges, ...assetChanges] };
}
