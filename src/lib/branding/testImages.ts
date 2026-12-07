import { crc32, deflateSync } from "node:zlib";

/** Hand-built, structurally valid raster images for tests (no image library involved). */

const u32 = (n: number) => Buffer.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const le16 = (n: number) => Buffer.from([n & 255, (n >> 8) & 255]);
const le32 = (n: number) => Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255]);

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  return Buffer.concat([u32(data.length), body, u32(crc32(body))]);
}

export function makePng(width: number, height: number, extra: { trailing?: Buffer; animated?: boolean; badCrc?: boolean } = {}): Buffer {
  const ihdr = Buffer.concat([u32(width), u32(height), Buffer.from([8, 2, 0, 0, 0])]);
  const raw = Buffer.alloc((width * 3 + 1) * height);
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr)];
  if (extra.animated) parts.push(chunk("acTL", Buffer.alloc(8)));
  const idat = chunk("IDAT", deflateSync(raw));
  if (extra.badCrc) idat[idat.length - 1] ^= 0xff;
  parts.push(idat, chunk("IEND", Buffer.alloc(0)));
  if (extra.trailing) parts.push(extra.trailing);
  return Buffer.concat(parts);
}

export function makeJpeg(width: number, height: number, opts: { truncate?: boolean } = {}): Buffer {
  const sof = Buffer.concat([Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08]), Buffer.from([height >> 8, height & 255, width >> 8, width & 255]), Buffer.from([0x03, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1])]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x0c, 0x03, 1, 0x00, 2, 0x11, 3, 0x11, 0x00, 0x3f, 0x00]);
  const body = Buffer.concat([Buffer.from([0xff, 0xd8]), sof, sos, Buffer.alloc(32, 0x55)]);
  return opts.truncate ? body : Buffer.concat([body, Buffer.from([0xff, 0xd9])]);
}

export function makeWebp(width: number, height: number, opts: { animated?: boolean; extra?: number } = {}): Buffer {
  const payload = opts.animated
    ? Buffer.concat([Buffer.from("VP8X"), le32(10), Buffer.from([0x02, 0, 0, 0]), Buffer.from([(width - 1) & 255, ((width - 1) >> 8) & 255, (width - 1) >> 16, (height - 1) & 255, ((height - 1) >> 8) & 255, (height - 1) >> 16])])
    : Buffer.concat([Buffer.from("VP8L"), le32(10), Buffer.from([0x2f]), le32(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)), Buffer.alloc(5)]);
  const padded = Buffer.concat([payload, Buffer.alloc(Math.max(0, 18 - payload.length) + (opts.extra ?? 0))]);
  return Buffer.concat([Buffer.from("RIFF"), le32(padded.length + 4), Buffer.from("WEBP"), padded]);
}

export function makeIco(size = 16): Buffer {
  const png = makePng(size, size);
  const entry = Buffer.concat([Buffer.from([size === 256 ? 0 : size, size === 256 ? 0 : size, 0, 0]), le16(1), le16(32), le32(png.length), le32(22)]);
  return Buffer.concat([Buffer.from([0, 0, 1, 0]), le16(1), entry, png]);
}
