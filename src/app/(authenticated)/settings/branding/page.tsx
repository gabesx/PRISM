import { getCurrentUser, hasPermission } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { readAuthConfig } from "@/lib/config/authConfig";
import { AUTH_CONFIG_DEFS } from "@/lib/config/authConfig";
import { brandAssetUrl } from "@/lib/branding/cache";
import type { BrandAssetKind } from "@/lib/branding/assetRules";
import { DRAFT_KEYS, type BrandingDraft } from "@/lib/branding/form";
import BrandingSettingsForm from "@/components/BrandingSettingsForm";

export const dynamic = "force-dynamic";

const toDraft = (get: (key: string) => unknown): BrandingDraft =>
  Object.fromEntries(Object.entries(DRAFT_KEYS).map(([field, key]) => [field, get(key)])) as BrandingDraft;

export default async function BrandingPage() {
  const user = await getCurrentUser();
  if (!user) return null;

  if (!hasPermission(user, "manage_settings")) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="text-sm text-slate-500 mt-2">
          Branding &amp; Appearance requires the <code>manage_settings</code> permission.
        </p>
      </div>
    );
  }

  const [config, assets] = await Promise.all([
    readAuthConfig(),
    prisma.brandAsset.findMany({ select: { kind: true, mime: true, width: true, height: true, byteSize: true, sha256: true } }),
  ]);
  const defaults = Object.fromEntries(AUTH_CONFIG_DEFS.map((d) => [d.key, d.default]));

  return (
    <BrandingSettingsForm
      initial={{
        values: toDraft((k) => (config as Record<string, unknown>)[k]),
        defaults: toDraft((k) => defaults[k]),
        assets: assets.map((a) => ({ kind: a.kind as BrandAssetKind, url: brandAssetUrl(a.kind, a.sha256), mime: a.mime, width: a.width, height: a.height, bytes: a.byteSize })),
      }}
    />
  );
}
