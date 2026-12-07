/** Which branding images exist and what each may be. Pure data, so the browser form can use it too. */

export const BRAND_ASSET_KINDS = ["logo_light", "logo_dark", "favicon", "login_background", "login_mascot"] as const;
export type BrandAssetKind = (typeof BRAND_ASSET_KINDS)[number];
export const isBrandAssetKind = (v: string): v is BrandAssetKind => (BRAND_ASSET_KINDS as readonly string[]).includes(v);

export type RasterMime = "image/png" | "image/jpeg" | "image/webp" | "image/x-icon";

export const BRAND_ASSET_RULES: Record<BrandAssetKind, { label: string; maxBytes: number; mimes: readonly RasterMime[]; minDim: number; maxDim: number; square: boolean }> = {
  logo_light: { label: "Logo (light)", maxBytes: 512 * 1024, mimes: ["image/png", "image/jpeg", "image/webp"], minDim: 16, maxDim: 2048, square: false },
  logo_dark: { label: "Logo (dark)", maxBytes: 512 * 1024, mimes: ["image/png", "image/jpeg", "image/webp"], minDim: 16, maxDim: 2048, square: false },
  favicon: { label: "Favicon", maxBytes: 128 * 1024, mimes: ["image/png", "image/x-icon"], minDim: 16, maxDim: 512, square: true },
  login_background: { label: "Login background", maxBytes: 1024 * 1024, mimes: ["image/png", "image/jpeg", "image/webp"], minDim: 320, maxDim: 4096, square: false },
  login_mascot: { label: "Login mascot", maxBytes: 1024 * 1024, mimes: ["image/png", "image/jpeg", "image/webp"], minDim: 64, maxDim: 4096, square: false },
};
