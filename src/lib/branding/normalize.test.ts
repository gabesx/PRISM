import { crc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { normalizeBrandAsset } from "./normalize";
import { validateBrandAsset } from "./assets";
import { makeIco, makePng } from "./testImages";

// Real images made with sharp, carrying metadata that must not survive.
const SECRET = "SECRET-AUTHOR-4f2a";
const GPS = { GPSLatitudeRef: "S", GPSLatitude: "6/1 12/1 0/1", GPSLongitudeRef: "E", GPSLongitude: "106/1 49/1 0/1" };
const base = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: { r: 30, g: 90, b: 160 } } });
const exifOf = (extra: Record<string, unknown> = {}) => ({ exif: { IFD0: { Copyright: SECRET, Artist: SECRET }, IFD3: GPS, ...extra } }) as Parameters<ReturnType<typeof base>["withMetadata"]>[0];
const has = (b: Buffer, needle: string) => b.includes(Buffer.from(needle));

/** A PNG chunk injected before IDAT, as tools use for tEXt/iTXt/eXIf metadata. */
function withPngChunk(png: Buffer, type: string, data: Buffer): Buffer {
  const u32 = (n: number) => Buffer.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
  const body = Buffer.concat([Buffer.from(type), data]);
  const chunk = Buffer.concat([u32(data.length), body, u32(crc32(body))]);
  const idat = png.indexOf(Buffer.from("IDAT")) - 4;
  return Buffer.concat([png.subarray(0, idat), chunk, png.subarray(idat)]);
}

const ok = (r: Awaited<ReturnType<typeof normalizeBrandAsset>>) => {
  expect(r.ok, r.ok ? "" : r.message).toBe(true);
  return r as Extract<typeof r, { ok: true }>;
};

describe("normalizeBrandAsset — metadata is removed", () => {
  it("JPEG: EXIF (author, GPS), is gone; the file is a fresh JPEG of the same size", async () => {
    const input = await base(300, 120).jpeg({ quality: 95 }).withMetadata(exifOf()).toBuffer();
    expect(has(input, SECRET)).toBe(true); // the fixture really carries it
    const out = ok(await normalizeBrandAsset("logo_light", input, "image/jpeg"));
    expect(out).toMatchObject({ mime: "image/jpeg", width: 300, height: 120 });
    expect(has(out.bytes, SECRET)).toBe(false);
    expect(has(out.bytes, "Exif")).toBe(false);
    const meta = await sharp(out.bytes).metadata();
    expect([meta.exif, meta.xmp, meta.iptc, meta.icc]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("PNG: tEXt, iTXt and eXIf chunks are gone", async () => {
    let png = makePng(120, 60);
    png = withPngChunk(png, "tEXt", Buffer.from(`Author\0${SECRET}`));
    png = withPngChunk(png, "iTXt", Buffer.from(`XML:com.adobe.xmp\0\0\0\0\0<x:xmpmeta>${SECRET}</x:xmpmeta>`));
    png = withPngChunk(png, "eXIf", Buffer.from(`MM\0*${SECRET}`));
    expect(has(png, SECRET)).toBe(true);
    const out = ok(await normalizeBrandAsset("logo_light", png, "image/png"));
    for (const marker of [SECRET, "tEXt", "iTXt", "eXIf", "xmpmeta"]) expect(has(out.bytes, marker), marker).toBe(false);
    expect(out).toMatchObject({ mime: "image/png", width: 120, height: 60 });
  });

  it("WebP: EXIF is gone", async () => {
    const input = await base(200, 100).webp().withMetadata(exifOf()).toBuffer();
    expect(has(input, SECRET)).toBe(true);
    const out = ok(await normalizeBrandAsset("logo_dark", input, "image/webp"));
    expect(has(out.bytes, SECRET)).toBe(false);
    expect(out.mime).toBe("image/webp");
    expect((await sharp(out.bytes).metadata()).exif).toBeUndefined();
  });

  it("ICO: every frame is rebuilt as a clean PNG", async () => {
    const framePng = withPngChunk(makePng(32, 32), "tEXt", Buffer.from(`Author\0${SECRET}`));
    const ico = makeIco(32);
    const plain = Buffer.concat([ico.subarray(0, 22), framePng]); // same header, dirty frame
    plain.writeUInt32LE(framePng.length, 6 + 8);
    expect(has(plain, SECRET)).toBe(true);
    const out = ok(await normalizeBrandAsset("favicon", plain, "image/x-icon"));
    expect(has(out.bytes, SECRET)).toBe(false);
    expect(out).toMatchObject({ mime: "image/x-icon", width: 32, height: 32 });
    expect(validateBrandAsset("favicon", out.bytes, "image/x-icon").ok).toBe(true);
  });

  it("applies EXIF orientation to the pixels before dropping it, so photos do not turn sideways", async () => {
    // 40 wide x 20 tall, tagged "rotate 90° clockwise to display": displayed as 20 x 40
    const input = await base(400, 200).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    expect((await sharp(input).metadata()).orientation).toBe(6);
    const out = ok(await normalizeBrandAsset("logo_light", input, "image/jpeg"));
    expect(out).toMatchObject({ width: 200, height: 400 });
    expect((await sharp(out.bytes).metadata()).orientation).toBeUndefined();
  });

  it("keeps transparency, and converts a wide-gamut profile to sRGB instead of just dropping it", async () => {
    const withAlpha = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 10, g: 20, b: 200, alpha: 0.5 } } }).png().toBuffer();
    const out = ok(await normalizeBrandAsset("logo_light", withAlpha, "image/png"));
    expect((await sharp(out.bytes).metadata()).hasAlpha).toBe(true);
    const p3 = await base(64, 64).toColourspace("rgb16").withIccProfile("p3").png().toBuffer();
    const converted = ok(await normalizeBrandAsset("logo_light", p3, "image/png"));
    expect((await sharp(converted.bytes).metadata()).icc).toBeUndefined();
  });

  it("the stored hash and size describe the new bytes, not the upload", async () => {
    const input = await base(300, 120).jpeg().withMetadata(exifOf()).toBuffer();
    const out = ok(await normalizeBrandAsset("logo_light", input, "image/jpeg"));
    expect(out.byteSize).toBe(out.bytes.length);
    expect(out.byteSize).not.toBe(input.length);
    expect(out.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("normalizeBrandAsset — invalid and hostile content", () => {
  it("still refuses everything the structural checks refuse (SVG, HTML, mismatched type, wrong kind)", async () => {
    for (const [bytes, type] of [
      [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), "image/svg+xml"],
      [Buffer.from("<html><script>alert(1)</script></html>"), "image/png"],
      [makePng(64, 64), "image/jpeg"],
    ] as const) {
      expect((await normalizeBrandAsset("logo_light", bytes, type)).ok).toBe(false);
    }
  });

  it("refuses an image that has a valid container but cannot actually be decoded", async () => {
    const png = makePng(64, 64);
    const broken = Buffer.from(png);
    const idat = broken.indexOf(Buffer.from("IDAT"));
    const len = broken.readUInt32BE(idat - 4);
    broken.fill(0xaa, idat + 4 + 2, idat + 4 + len); // garbage compressed data...
    broken.writeUInt32BE(crc32(broken.subarray(idat, idat + 4 + len)), idat + 4 + len); // ...with a correct checksum, so the container still looks fine
    expect(validateBrandAsset("logo_light", broken, "image/png").ok).toBe(true);
    const res = await normalizeBrandAsset("logo_light", broken, "image/png");
    expect(res.ok).toBe(false);
    expect(res.ok ? "" : res.message).toMatch(/could not be read/);
  });

  it("refuses an icon whose frame is an old-style bitmap, with a useful message", async () => {
    const ico = Buffer.concat([Buffer.from([0, 0, 1, 0, 1, 0]), Buffer.from([32, 32, 0, 0, 1, 0, 32, 0]), Buffer.from([48, 0, 0, 0, 22, 0, 0, 0]), Buffer.from([40, 0, 0, 0]), Buffer.alloc(44)]);
    const res = await normalizeBrandAsset("favicon", ico, "image/x-icon");
    expect(res.ok).toBe(false);
    expect(res.ok ? "" : res.message).toMatch(/PNG/);
  });

  it("enforces the decompression budget: a header claiming more than 16 megapixels is refused before decoding", async () => {
    const huge = makePng(4096, 4001); // 16.4 MP, still a tiny file because it is all one colour
    expect(huge.length).toBeLessThan(200 * 1024);
    const res = await normalizeBrandAsset("login_background", huge, "image/png");
    expect(res.ok).toBe(false);
    expect(res.ok ? "" : res.message).toMatch(/dimensions are not acceptable/);
  });

  it("an image at exactly the budget is decoded and re-encoded within memory limits", async () => {
    const res = await normalizeBrandAsset("login_background", makePng(4000, 4000), "image/png"); // 16.0 MP of one colour
    expect(res.ok, res.ok ? "" : res.message).toBe(true);
  });

  it("refuses a re-encoded result that would exceed the kind's size limit", async () => {
    // noise does not compress: a 500 KB-ish noisy PNG re-encodes bigger than the 128 KB favicon limit would allow
    const noise = await sharp({ create: { width: 256, height: 256, channels: 3, background: { r: 128, g: 128, b: 128 }, noise: { type: "gaussian", mean: 128, sigma: 60 } } }).png({ compressionLevel: 9 }).toBuffer();
    expect(noise.length).toBeGreaterThan(128 * 1024);
    const res = await normalizeBrandAsset("favicon", noise, "image/png");
    expect(res.ok).toBe(false);
    expect(res.ok ? "" : res.message).toMatch(/the limit is 128 KB/);
  });
});
