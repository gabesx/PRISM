import { createHash } from "node:crypto";

/**
 * Validation of an uploaded branding image, from the bytes up. The declared type is only a claim: the file's own
 * signature and structure decide what it is, and the two must agree. Raster formats only — no SVG, so there is no
 * markup to sanitise — and every limit is checked before anything is stored.
 *
 * What is NOT done: the image is not decoded or re-encoded, so metadata (EXIF and similar) stays in the file. The
 * bytes are only ever served back as an image with a fixed type, `nosniff` and a sandboxing CSP.
 */

import { BRAND_ASSET_RULES, type BrandAssetKind, type RasterMime } from "@/lib/branding/assetRules";

export { BRAND_ASSET_KINDS, BRAND_ASSET_RULES, isBrandAssetKind } from "@/lib/branding/assetRules";
export type { BrandAssetKind, RasterMime } from "@/lib/branding/assetRules";

const MAX_PIXELS = 16_000_000; // a small file can still decode to a huge bitmap

export type AssetCheck =
  | { ok: true; mime: RasterMime; width: number; height: number; byteSize: number; sha256: string }
  | { ok: false; message: string };

const fail = (message: string): AssetCheck => ({ ok: false, message });

type Sniffed = { mime: RasterMime; width: number; height: number } | { error: string };

const u16be = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u32be = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u16le = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32le = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const ascii = (b: Uint8Array, o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function sniffPng(b: Uint8Array): Sniffed {
  if (b.length < 33 || u32be(b, 8) !== 13 || ascii(b, 12, 4) !== "IHDR") return { error: "This PNG is damaged." };
  const width = u32be(b, 16);
  const height = u32be(b, 20);
  let o = 8;
  let sawIdat = false;
  for (let chunks = 0; chunks < 10_000; chunks++) {
    if (o + 12 > b.length) return { error: "This PNG is truncated." };
    const len = u32be(b, o);
    const type = ascii(b, o + 4, 4);
    if (len > b.length - o - 12) return { error: "This PNG is truncated." };
    if (crc32(b.subarray(o + 4, o + 8 + len)) !== u32be(b, o + 8 + len)) return { error: "This PNG is damaged (checksum mismatch)." };
    if (type === "acTL") return { error: "Animated images are not allowed." };
    if (type === "IDAT") sawIdat = true;
    o += 12 + len;
    if (type === "IEND") {
      if (o !== b.length) return { error: "This file has extra data after the end of the PNG." };
      if (!sawIdat) return { error: "This PNG has no image data." };
      return { mime: "image/png", width, height };
    }
  }
  return { error: "This PNG is damaged." };
}

function sniffJpeg(b: Uint8Array): Sniffed {
  let o = 2;
  let dims: { width: number; height: number } | null = null;
  while (o + 4 <= b.length && !dims) {
    if (b[o] !== 0xff) return { error: "This JPEG is damaged." };
    const marker = b[o + 1];
    if (marker === 0xff) { o++; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { o += 2; continue; }
    const len = u16be(b, o + 2);
    if (len < 2 || o + 2 + len > b.length) return { error: "This JPEG is truncated." };
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (len < 8) return { error: "This JPEG is damaged." };
      dims = { height: u16be(b, o + 5), width: u16be(b, o + 7) };
    }
    o += 2 + len;
  }
  if (!dims) return { error: "This JPEG is damaged (no image header)." };
  let end = b.length;
  while (end > 2 && b[end - 1] === 0) end--;
  if (b[end - 2] !== 0xff || b[end - 1] !== 0xd9) return { error: "This JPEG is truncated or has extra data after the end of the image." };
  return { mime: "image/jpeg", ...dims };
}

function sniffWebp(b: Uint8Array): Sniffed {
  if (b.length < 30 || u32le(b, 4) + 8 !== b.length) return { error: "This WebP is truncated or has extra data." };
  const kind = ascii(b, 12, 4);
  if (kind === "VP8 ") {
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return { error: "This WebP is damaged." };
    return { mime: "image/webp", width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  }
  if (kind === "VP8L") {
    if (b[20] !== 0x2f) return { error: "This WebP is damaged." };
    const width = 1 + (b[21] | ((b[22] & 0x3f) << 8));
    const height = 1 + ((b[22] >> 6) | (b[23] << 2) | ((b[24] & 0x0f) << 10));
    return { mime: "image/webp", width, height };
  }
  if (kind === "VP8X") {
    if (b[20] & 0x02) return { error: "Animated images are not allowed." };
    return { mime: "image/webp", width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
  }
  return { error: "This WebP is damaged." };
}

function sniffIco(b: Uint8Array): Sniffed {
  const count = u16le(b, 4);
  if (count < 1 || count > 16 || b.length < 6 + count * 16) return { error: "This icon is damaged." };
  let width = 0;
  let height = 0;
  for (let i = 0; i < count; i++) {
    const e = 6 + i * 16;
    const size = u32le(b, e + 8);
    const offset = u32le(b, e + 12);
    if (offset < 6 + count * 16 || size < 8 || offset + size > b.length) return { error: "This icon is damaged." };
    const isPng = u32be(b, offset) === 0x89504e47;
    if (!isPng && u32le(b, offset) !== 40) return { error: "This icon is damaged." };
    width = Math.max(width, b[e] || 256);
    height = Math.max(height, b[e + 1] || 256);
  }
  return { mime: "image/x-icon", width, height };
}

function sniff(b: Uint8Array): Sniffed | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return sniffPng(b);
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return sniffJpeg(b);
  if (b.length >= 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return sniffWebp(b);
  if (b.length >= 6 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return sniffIco(b);
  return null;
}

const normalizeMime = (m: string) => {
  const t = m.split(";")[0].trim().toLowerCase();
  return t === "image/vnd.microsoft.icon" ? "image/x-icon" : t;
};

/** `maxBytes` overrides the kind's built-in size limit (the login mascot's is an administrator setting); every other check is unchanged. */
export function validateBrandAsset(kind: BrandAssetKind, bytes: Uint8Array, declaredMime: string, maxBytes?: number): AssetCheck {
  const rule = { ...BRAND_ASSET_RULES[kind], ...(maxBytes ? { maxBytes } : {}) };
  const allowed = rule.mimes.map((m) => (m === "image/x-icon" ? "ICO" : m.replace("image/", "").toUpperCase())).join(", ");
  if (bytes.length === 0) return fail(`${rule.label}: the file is empty.`);
  if (bytes.length > rule.maxBytes) return fail(`${rule.label}: the file is ${(bytes.length / 1024).toFixed(0)} KB; the limit is ${rule.maxBytes / 1024} KB.`);

  const found = sniff(bytes);
  if (!found) return fail(`${rule.label}: this is not a supported image. Use ${allowed}.`);
  if ("error" in found) {
    const hint = kind === "login_mascot" && /^Animated/.test(found.error) ? " To animate the mascot, upload a static sprite sheet (one PNG or WebP holding all the frames in a grid) and turn on “Animate the mascot” in Branding." : "";
    return fail(`${rule.label}: ${found.error}${hint}`);
  }
  if (!rule.mimes.includes(found.mime)) return fail(`${rule.label}: ${found.mime.replace("image/", "").toUpperCase()} is not allowed here. Use ${allowed}.`);
  if (normalizeMime(declaredMime) !== found.mime) return fail(`${rule.label}: the file's type does not match what was declared (${declaredMime || "none"}).`);

  const { width, height } = found;
  if (width < 1 || height < 1 || width * height > MAX_PIXELS) return fail(`${rule.label}: the image dimensions are not acceptable.`);
  if (Math.min(width, height) < rule.minDim) return fail(`${rule.label}: the image is ${width}×${height}; the smallest side must be at least ${rule.minDim}px.`);
  if (Math.max(width, height) > rule.maxDim) return fail(`${rule.label}: the image is ${width}×${height}; the largest side must be at most ${rule.maxDim}px.`);
  if (rule.square && width !== height) return fail(`${rule.label}: the image is ${width}×${height}; it must be square.`);

  return { ok: true, mime: found.mime, width, height, byteSize: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}
