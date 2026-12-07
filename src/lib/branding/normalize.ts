import { createHash } from "node:crypto";
import sharp from "sharp";
import { BRAND_ASSET_RULES, validateBrandAsset, type AssetCheck, type BrandAssetKind, type RasterMime } from "@/lib/branding/assets";

/**
 * Normalising a branding image: decode it and write it back out, so what is stored and served is a fresh file made from
 * the pixels alone. Everything else in the upload — EXIF (camera, GPS, author), XMP, IPTC, text chunks, ICC profiles,
 * thumbnails, comments, trailing bytes — is gone because it was never copied.
 *
 *  - The same format goes in and comes out (PNG, JPEG, WebP, and PNG-compressed ICO).
 *  - EXIF orientation is applied to the pixels before the tag is dropped, so a phone photo does not turn sideways.
 *  - Colours are converted to sRGB first, so removing a profile does not shift them.
 *  - The decoder is told the pixel budget up front (a hostile header cannot make it allocate more) and to fail on any
 *    error rather than recover from damage.
 *  - The result goes through the same size and dimension checks as an upload, so re-encoding cannot sneak past a limit.
 *
 * `validateBrandAsset` runs first and stays: it is cheap, and no byte reaches the decoder until the container is sane.
 * Re-encoding JPEG and WebP is lossy (quality 90).
 */

const MAX_PIXELS = 16_000_000;
sharp.cache(false); // do not keep decoded input around between requests

export type NormalizedAsset = Extract<AssetCheck, { ok: true }> & { bytes: Buffer };
export type NormalizeResult = NormalizedAsset | { ok: false; message: string };

const unreadable = (kind: BrandAssetKind): NormalizeResult => ({
  ok: false,
  message: `${BRAND_ASSET_RULES[kind].label}: the image could not be read. It may be damaged or not a real image.`,
});

const decoder = (input: Uint8Array) => sharp(input, { limitInputPixels: MAX_PIXELS, failOn: "error", animated: false }).rotate().toColourspace("srgb");

async function reencode(input: Uint8Array, mime: Exclude<RasterMime, "image/x-icon">): Promise<Buffer> {
  const img = decoder(input);
  if (mime === "image/png") return img.png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
  if (mime === "image/jpeg") return img.jpeg({ quality: 90 }).toBuffer();
  return img.webp({ quality: 90 }).toBuffer();
}

const u32le = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const le16 = (n: number) => Buffer.from([n & 255, (n >> 8) & 255]);
const le32 = (n: number) => Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255]);
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47];

/** Rebuild an .ico from its frames, each re-encoded as a clean PNG. A frame stored as a legacy BMP cannot be handled. */
async function reencodeIco(input: Uint8Array): Promise<Buffer | "bmp"> {
  const count = input[4] | (input[5] << 8);
  const frames: { png: Buffer; width: number; height: number }[] = [];
  for (let i = 0; i < count; i++) {
    const e = 6 + i * 16;
    const size = u32le(input, e + 8);
    const offset = u32le(input, e + 12);
    const frame = input.subarray(offset, offset + size);
    if (!PNG_SIGNATURE.every((v, j) => frame[j] === v)) return "bmp";
    const png = await reencode(frame, "image/png");
    const meta = await sharp(png).metadata();
    frames.push({ png, width: meta.width ?? 0, height: meta.height ?? 0 });
  }
  let offset = 6 + frames.length * 16;
  const entries = frames.map((f) => {
    const entry = Buffer.concat([Buffer.from([f.width >= 256 ? 0 : f.width, f.height >= 256 ? 0 : f.height, 0, 0]), le16(1), le16(32), le32(f.png.length), le32(offset)]);
    offset += f.png.length;
    return entry;
  });
  return Buffer.concat([Buffer.from([0, 0, 1, 0]), le16(frames.length), ...entries, ...frames.map((f) => f.png)]);
}

/** Validate, re-encode, and validate the result. `mime` is what the upload declared; the stored type is what it really is. */
export async function normalizeBrandAsset(kind: BrandAssetKind, input: Uint8Array, declaredMime: string, maxBytes?: number): Promise<NormalizeResult> {
  const first = validateBrandAsset(kind, input, declaredMime, maxBytes);
  if (!first.ok) return first;
  try {
    let out: Buffer;
    if (first.mime === "image/x-icon") {
      const ico = await reencodeIco(input);
      if (ico === "bmp") {
        return { ok: false, message: `${BRAND_ASSET_RULES[kind].label}: this icon stores an image in the old bitmap format. Save it with PNG-compressed images, or upload a PNG.` };
      }
      out = ico;
    } else {
      out = await reencode(input, first.mime);
    }
    const second = validateBrandAsset(kind, out, first.mime, maxBytes);
    if (!second.ok) return second;
    return { ...second, bytes: out, sha256: createHash("sha256").update(out).digest("hex") };
  } catch {
    return unreadable(kind);
  }
}
