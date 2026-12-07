import { readSavedAuthConfig } from "@/lib/config/authConfig";
import { brandAssetUrl, getBrandAssetHashes } from "@/lib/branding/cache";

export type ShellBranding = { name: string | null; logoUrl: string | null; faviconUrl: string | null };

/**
 * Branding for the signed-in shell and the document head. `name` is null unless an admin has explicitly saved an
 * application name, so an installation with no saved branding keeps its built-in naming everywhere. Never throws:
 * a failure here must not take a page down, it just means built-in branding.
 */
export async function getShellBranding(): Promise<ShellBranding> {
  try {
    const [saved, hashes] = await Promise.all([readSavedAuthConfig(), getBrandAssetHashes()]);
    const url = (kind: string) => (hashes.has(kind) ? brandAssetUrl(kind, hashes.get(kind)!) : null);
    return { name: saved["branding.app_name"] ?? null, logoUrl: url("logo_light"), faviconUrl: url("favicon") };
  } catch {
    return { name: null, logoUrl: null, faviconUrl: null };
  }
}
