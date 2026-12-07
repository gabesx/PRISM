import { BRAND_ASSET_RULES, type BrandAssetKind } from "@/lib/branding/assetRules";
import { MASCOT_MAX_MB, mascotMaxBytes } from "@/lib/branding/limits";

/** The size limit for one upload: the login mascot's is the administrator's setting (`branding.mascot_max_mb`), every other image keeps its built-in limit. */
export function uploadMaxBytes(kind: BrandAssetKind, mascotMb: number): number {
  return kind === "login_mascot" ? mascotMaxBytes(mascotMb) : BRAND_ASSET_RULES[kind].maxBytes;
}

/** The mascot cap that applies to a save: the value in the patch when it is valid (so raising the cap and uploading a bigger file work in one save), else the saved one. */
export function effectiveMascotMb(patchValue: unknown, savedMb: number): number {
  return typeof patchValue === "number" && Number.isInteger(patchValue) && patchValue >= MASCOT_MAX_MB.min && patchValue <= MASCOT_MAX_MB.max ? patchValue : savedMb;
}
