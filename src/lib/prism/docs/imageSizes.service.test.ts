import { beforeEach, describe, expect, it, vi } from "vitest";
import { readImageSizes, resetImageSizeCache, type DocsCtx } from "./service";

// PERF-01: reading picture sizes for a document, with every bound: how many, what for, what happens when GitHub refuses or a file is not a picture.
const png = (w: number, h: number) => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, w >> 24, w >> 16, w >> 8, w & 255, h >> 24, h >> 16, h >> 8, h & 255, 0, 0, 0, 0, 0]);
const raw = (b: Uint8Array) => new Response(b as unknown as BodyInit, { status: 200, headers: { "content-type": "application/vnd.github.raw+json" } });
const c = { token: "ghu_alice" } as unknown as DocsCtx;

describe("readImageSizes", () => {
  beforeEach(resetImageSizeCache);

  it("reads each picture's size with the caller's own token, one request per picture", async () => {
    const f = vi.fn(async (u: string) => raw(u.includes("a.png") ? png(640, 480) : png(10, 20)));
    const out = await readImageSizes(c, "42", "main", ["img/a.png", "img/b.png"], { fetch: f as never });
    expect(out).toEqual({ "img/a.png": { width: 640, height: 480 }, "img/b.png": { width: 10, height: 20 } });
    expect(f).toHaveBeenCalledTimes(2);
    for (const call of f.mock.calls) expect(((call as unknown as [string, RequestInit])[1].headers as Record<string, string>).Authorization).toBe("Bearer ghu_alice");
  });

  it("does not guess: a picture whose size cannot be read, or that GitHub cannot serve, is simply left out", async () => {
    const f = vi.fn(async (u: string) => (u.includes("bad") ? raw(Uint8Array.from([1, 2, 3])) : u.includes("gone") ? new Response("{}", { status: 404 }) : raw(png(5, 5))));
    const out = await readImageSizes(c, "42", "main", ["bad.png", "gone.png", "ok.png"], { fetch: f as never });
    expect(Object.keys(out)).toEqual(["ok.png"]);
  });

  it("probes at most 24 pictures per document, and ignores anything that is not a supported picture path", async () => {
    const f = vi.fn(async () => raw(png(1, 1)));
    const many = Array.from({ length: 40 }, (_, i) => `i${i}.png`);
    const out = await readImageSizes(c, "42", "main", [...many, "notes.txt"], { fetch: f as never });
    expect(f).toHaveBeenCalledTimes(24);
    expect(Object.keys(out)).toHaveLength(24);
    f.mockClear();
    await readImageSizes(c, "42", "main", ["notes.txt", "doc.md"], { fetch: f as never });
    expect(f).not.toHaveBeenCalled();
  });

  it("remembers sizes (including 'unreadable') for the same repository, branch and path, but not across branches or repositories", async () => {
    const f = vi.fn(async (u: string) => (u.includes("bad") ? raw(Uint8Array.from([9])) : raw(png(7, 7))));
    await readImageSizes(c, "42", "main", ["a.png", "bad.png"], { fetch: f as never });
    expect(f).toHaveBeenCalledTimes(2);
    const again = await readImageSizes(c, "42", "main", ["a.png", "bad.png"], { fetch: f as never });
    expect(f).toHaveBeenCalledTimes(2); // both served from memory
    expect(again).toEqual({ "a.png": { width: 7, height: 7 } });
    await readImageSizes(c, "42", "dev", ["a.png"], { fetch: f as never });
    await readImageSizes(c, "43", "main", ["a.png"], { fetch: f as never });
    expect(f).toHaveBeenCalledTimes(4);
  });

  it("does not remember a failure (it is tried again next time)", async () => {
    const f = vi.fn(async () => new Response("{}", { status: 500 }));
    await readImageSizes(c, "42", "main", ["a.png"], { fetch: f as never });
    await readImageSizes(c, "42", "main", ["a.png"], { fetch: f as never });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("stops asking GitHub as soon as the token is rejected or the rate limit is hit", async () => {
    const f = vi.fn(async () => new Response("{}", { status: 401 }));
    const out = await readImageSizes(c, "42", "main", Array.from({ length: 24 }, (_, i) => `i${i}.png`), { fetch: f as never });
    expect(out).toEqual({});
    expect(f.mock.calls.length).toBeLessThanOrEqual(6); // only the requests already in flight (concurrency 6), then no more
  });

  it("never waits much longer than its budget when GitHub is slow", async () => {
    const f = vi.fn(() => new Promise<Response>(() => undefined)); // never answers
    const t0 = Date.now();
    const out = await readImageSizes(c, "42", "main", ["a.png", "b.png"], { fetch: f as never });
    expect(out).toEqual({});
    expect(Date.now() - t0).toBeLessThan(5000);
  }, 10_000);
});
