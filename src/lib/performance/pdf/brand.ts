import sharp from "sharp";
import { prisma } from "@/lib/db";
import { getShellBranding } from "@/lib/branding/shell";
import type { PdfBrand } from "./reportPdf";

export const DEFAULT_APP_NAME = "Performance";

/**
 * The application name and logo the PDF is branded with: the same ones the app header shows. The name is whatever an admin
 * saved under Branding (the built-in "Performance" otherwise); the logo is the light logo, converted to PNG when it is a
 * WebP, because a PDF can only embed PNG and JPEG. With no logo, or one that cannot be read, the PDF uses a text mark.
 */
export async function loadPdfBrand(): Promise<PdfBrand> {
  const branding = await getShellBranding();
  const appName = branding.name?.trim() || DEFAULT_APP_NAME;

  let logo: PdfBrand["logo"] = null;
  try {
    const asset = await prisma.brandAsset.findUnique({ where: { kind: "logo_light" }, select: { mime: true, data: true } });
    if (asset) {
      const bytes = new Uint8Array(asset.data);
      if (asset.mime === "image/png") logo = { bytes, kind: "png" };
      else if (asset.mime === "image/jpeg") logo = { bytes, kind: "jpg" };
      else if (asset.mime === "image/webp") logo = { bytes: new Uint8Array(await sharp(asset.data).png().toBuffer()), kind: "png" };
    }
  } catch {
    logo = null;
  }
  return { appName, logo };
}
