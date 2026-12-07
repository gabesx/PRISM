import { describe, expect, it } from "vitest";
import { imageSizeFromBytes } from "./imageSize";

const u8 = (...n: number[]) => Uint8Array.from(n);
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const pad = (a: number[], n: number) => Uint8Array.from([...a, ...Array(Math.max(0, n - a.length)).fill(0)]);

const png = (w: number, h: number) => pad([0x89, ...ascii("PNG"), 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...ascii("IHDR"), ...be32(w), ...be32(h)], 33);
const gif = (w: number, h: number) => pad([...ascii("GIF89a"), w & 255, w >> 8, h & 255, h >> 8], 13);
const riff = (fourcc: string, body: number[]) => pad([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP"), ...ascii(fourcc), 0, 0, 0, 0, ...body], 40);
const le24 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];

/** A JPEG: optional EXIF orientation (little endian), then a baseline frame header. */
function jpeg(w: number, h: number, orientation?: number) {
  const out = [0xff, 0xd8];
  if (orientation !== undefined) {
    const tiff = [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0, 0, 0, 0, 0];
    const body = [...ascii("Exif"), 0, 0, ...tiff];
    out.push(0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255, ...body);
  }
  out.push(0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1);
  return Uint8Array.from(out);
}
const svg = (head: string) => new TextEncoder().encode(`<?xml version="1.0"?><!-- c --><svg ${head}><rect/></svg>`);

describe("imageSizeFromBytes", () => {
  it("reads PNG and GIF", () => {
    expect(imageSizeFromBytes(png(640, 480), "image/png")).toEqual({ width: 640, height: 480 });
    expect(imageSizeFromBytes(gif(300, 150), "image/gif")).toEqual({ width: 300, height: 150 });
  });
  it("reads the three WebP flavours", () => {
    expect(imageSizeFromBytes(riff("VP8X", [0, 0, 0, 0, ...le24(799), ...le24(399)]), "image/webp")).toEqual({ width: 800, height: 400 });
    const w = 1024, h = 512; // VP8L packs 14-bit values minus one
    const bits = [0x2f, (w - 1) & 255, (((w - 1) >> 8) & 0x3f) | (((h - 1) & 3) << 6), ((h - 1) >> 2) & 255, ((h - 1) >> 10) & 0x0f];
    expect(imageSizeFromBytes(riff("VP8L", bits), "image/webp")).toEqual({ width: 1024, height: 512 });
    expect(imageSizeFromBytes(riff("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, 320 & 255, 320 >> 8, 200, 0]), "image/webp")).toEqual({ width: 320, height: 200 });
  });
  it("reads a JPEG, and swaps the sides when EXIF says the picture is turned a quarter", () => {
    expect(imageSizeFromBytes(jpeg(1200, 800), "image/jpeg")).toEqual({ width: 1200, height: 800 });
    expect(imageSizeFromBytes(jpeg(1200, 800, 1), "image/jpeg")).toEqual({ width: 1200, height: 800 });
    expect(imageSizeFromBytes(jpeg(1200, 800, 3), "image/jpeg")).toEqual({ width: 1200, height: 800 });
    expect(imageSizeFromBytes(jpeg(1200, 800, 6), "image/jpeg")).toEqual({ width: 800, height: 1200 }); // browsers show it rotated
    expect(imageSizeFromBytes(jpeg(1200, 800, 8), "image/jpeg")).toEqual({ width: 800, height: 1200 });
  });
  it("reads an SVG from width and height, or from the viewBox, and refuses relative sizes", () => {
    expect(imageSizeFromBytes(svg('width="120" height="60"'), "image/svg+xml")).toEqual({ width: 120, height: 60 });
    expect(imageSizeFromBytes(svg('width="120px" height="60.5px" viewBox="0 0 1 1"'), "image/svg+xml")).toEqual({ width: 120, height: 61 });
    expect(imageSizeFromBytes(svg('viewBox="0 0 200 100"'), "image/svg+xml")).toEqual({ width: 200, height: 100 });
    expect(imageSizeFromBytes(svg('width="300" viewBox="0 0 200 100"'), "image/svg+xml")).toEqual({ width: 300, height: 150 });
    expect(imageSizeFromBytes(svg('width="100%" height="100%"'), "image/svg+xml")).toBeNull(); // no viewBox: unknown, not guessed
    expect(imageSizeFromBytes(svg('width="100%" height="100%" viewBox="0 0 40 20"'), "image/svg+xml")).toEqual({ width: 40, height: 20 });
    expect(imageSizeFromBytes(svg('width="2em" height="1em"'), "image/svg+xml")).toBeNull();
    expect(imageSizeFromBytes(new TextEncoder().encode("<html>not an svg</html>"), "image/svg+xml")).toBeNull();
  });
  it("answers null for formats it does not parse, truncated files, a wrong type and absurd sizes", () => {
    expect(imageSizeFromBytes(png(10, 10), "image/avif")).toBeNull();
    expect(imageSizeFromBytes(png(10, 10), "image/jpeg")).toBeNull(); // bytes do not match the declared type
    expect(imageSizeFromBytes(png(10, 10).subarray(0, 12), "image/png")).toBeNull();
    expect(imageSizeFromBytes(u8(), "image/png")).toBeNull();
    expect(imageSizeFromBytes(u8(0xff, 0xd8, 0xff), "image/jpeg")).toBeNull();
    expect(imageSizeFromBytes(png(0, 10), "image/png")).toBeNull();
    expect(imageSizeFromBytes(png(100_000, 10), "image/png")).toBeNull();
    expect(imageSizeFromBytes(Uint8Array.from(Array.from({ length: 5000 }, (_, i) => (i * 37) % 256)), "image/jpeg")).toBeNull(); // noise never loops forever or throws
  });
});
