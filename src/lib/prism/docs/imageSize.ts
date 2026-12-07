// PERF-01: the pixel size of an image from the first bytes of the file, so the page can reserve its space before the picture arrives (no layout shift).
// Pure and bounded: it reads at most the bytes it is given, never allocates from a size field, and answers null for anything it does not fully understand
// (unknown format, truncated header, absurd values). Unknown means "no width/height attributes": it never guesses a ratio. AVIF is not parsed (null).

export type ImageSize = { width: number; height: number };
const MAX_SIDE = 30_000;
const ok = (w: number, h: number): ImageSize | null => (Number.isFinite(w) && Number.isFinite(h) && w >= 1 && h >= 1 && w <= MAX_SIDE && h <= MAX_SIDE ? { width: Math.round(w), height: Math.round(h) } : null);

const be16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const be32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const le16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const le24 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
const ascii = (b: Uint8Array, o: number, s: string) => o + s.length <= b.length && [...s].every((ch, i) => b[o + i] === ch.charCodeAt(0));

function png(b: Uint8Array): ImageSize | null {
  if (b.length < 24 || b[0] !== 0x89 || !ascii(b, 1, "PNG") || !ascii(b, 12, "IHDR")) return null;
  return ok(be32(b, 16), be32(b, 20));
}

function gif(b: Uint8Array): ImageSize | null {
  if (b.length < 10 || !(ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a"))) return null;
  return ok(le16(b, 6), le16(b, 8));
}

function webp(b: Uint8Array): ImageSize | null {
  if (b.length < 30 || !ascii(b, 0, "RIFF") || !ascii(b, 8, "WEBP")) return null;
  if (ascii(b, 12, "VP8X")) return ok(le24(b, 24) + 1, le24(b, 27) + 1);
  if (ascii(b, 12, "VP8L")) {
    if (b[20] !== 0x2f) return null;
    return ok(1 + (b[21] | ((b[22] & 0x3f) << 8)), 1 + ((b[22] >> 6) | (b[23] << 2) | ((b[24] & 0x0f) << 10)));
  }
  if (ascii(b, 12, "VP8 ")) {
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    return ok(le16(b, 26) & 0x3fff, le16(b, 28) & 0x3fff);
  }
  return null;
}

/** EXIF orientation (1 to 8) from an APP1 segment body, or 1 when absent or unreadable. Orientations 5 to 8 swap width and height on screen. */
function exifOrientation(b: Uint8Array, start: number, end: number): number {
  if (end - start < 14 || !ascii(b, start, "Exif\0\0")) return 1;
  const t = start + 6;
  const little = b[t] === 0x49 && b[t + 1] === 0x49;
  if (!little && !(b[t] === 0x4d && b[t + 1] === 0x4d)) return 1;
  const r16 = (o: number) => (little ? le16(b, o) : be16(b, o));
  const r32 = (o: number) => (little ? (le16(b, o) | (le16(b, o + 2) << 16)) >>> 0 : be32(b, o));
  const ifd = t + r32(t + 4);
  if (ifd < t || ifd + 2 > end) return 1;
  const n = Math.min(r16(ifd), 64);
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > end) return 1;
    if (r16(e) === 0x0112) {
      const v = r16(e + 8);
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

function jpeg(b: Uint8Array): ImageSize | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let o = 2;
  let orientation = 1;
  for (let guard = 0; guard < 200 && o + 4 <= b.length; guard++) {
    if (b[o] !== 0xff) return null;
    const m = b[o + 1];
    if (m === 0xff) { o++; continue; } // fill byte
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { o += 2; continue; } // markers without a length
    const len = be16(b, o + 2);
    if (len < 2) return null;
    if (m === 0xe1) orientation = exifOrientation(b, o + 4, Math.min(o + 2 + len, b.length));
    const sof = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
    if (sof) {
      if (o + 9 > b.length) return null;
      const h = be16(b, o + 5);
      const w = be16(b, o + 7);
      return orientation >= 5 ? ok(h, w) : ok(w, h);
    }
    if (m === 0xda) return null; // image data starts without a frame header: not understood
    o += 2 + len;
  }
  return null;
}

/** A plain number of pixels ("120", "120px", "12.5"); anything relative or with another unit ("100%", "2em", "auto") is not a size. */
const px = (v: string | undefined): number | null => {
  const m = v ? /^\s*(\d{1,6}(?:\.\d{1,3})?)\s*(?:px)?\s*$/.exec(v) : null;
  return m ? Number(m[1]) : null;
};

function svg(b: Uint8Array): ImageSize | null {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(b.subarray(0, Math.min(b.length, 8192)));
  const i = text.search(/<svg[\s>]/i);
  if (i < 0) return null;
  const tag = text.slice(i, i + 2000);
  const end = tag.indexOf(">");
  if (end < 0) return null;
  const head = tag.slice(0, end);
  const attr = (name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(head)?.slice(1).find((x) => x !== undefined);
  const w = px(attr("width"));
  const h = px(attr("height"));
  if (w && h) return ok(w, h);
  const vb = attr("viewBox")?.trim().split(/[\s,]+/).map(Number);
  if (vb && vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0) {
    if (w) return ok(w, (w * vb[3]) / vb[2]);
    if (h) return ok((h * vb[2]) / vb[3], h);
    return ok(vb[2], vb[3]);
  }
  return null;
}

/** The size of the image in `bytes` (the start of the file is enough), or null when it cannot be read with certainty. */
export function imageSizeFromBytes(bytes: Uint8Array, contentType: string): ImageSize | null {
  try {
    switch (contentType) {
      case "image/png": return png(bytes);
      case "image/gif": return gif(bytes);
      case "image/webp": return webp(bytes);
      case "image/jpeg": return jpeg(bytes);
      case "image/svg+xml": return svg(bytes);
      default: return null;
    }
  } catch {
    return null;
  }
}
