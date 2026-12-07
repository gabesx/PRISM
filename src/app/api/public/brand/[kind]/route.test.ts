import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createPrismaMock } from "@/test/harness";
import { makePng } from "@/lib/branding/testImages";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const { GET } = await import("./route");
const { resetRateLimitMemory } = await import("@/lib/rateLimit");

const png = makePng(32, 32);
const SHA = "c0ffee".repeat(10) + "abcd";
const row = { kind: "logo_light", mime: "image/png", data: png, sha256: SHA };

const get = (kind: string, query = "", headers: Record<string, string> = {}, ip = "5.5.5.5") =>
  GET(new NextRequest(`http://localhost/api/public/brand/${kind}${query}`, { headers: { "x-forwarded-for": ip, ...headers } }), { params: Promise.resolve({ kind }) });

beforeEach(() => {
  db.reset();
  resetRateLimitMemory();
  db.on("brandAsset.findUnique", row);
});

describe("GET /api/public/brand/[kind]", () => {
  it("serves the image bytes with a fixed image type and the defensive headers", async () => {
    const res = await get("logo_light");
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(png)).toBe(true);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
    expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(res.headers.get("content-disposition")).toBe('inline; filename="logo_light.png"');
    expect(res.headers.get("content-length")).toBe(String(png.length));
    expect(res.headers.get("etag")).toBe(`"${SHA}"`);
  });

  it("caches for a year only when the URL carries the current content hash; otherwise it revalidates", async () => {
    expect((await get("logo_light", `?v=${SHA.slice(0, 12)}`)).headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect((await get("logo_light", "?v=000000000000")).headers.get("cache-control")).toBe("public, max-age=300, must-revalidate");
    expect((await get("logo_light")).headers.get("cache-control")).toBe("public, max-age=300, must-revalidate");
  });

  it("answers 304 to a matching ETag, without the body", async () => {
    const res = await get("logo_light", "", { "if-none-match": `"${SHA}"` });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe("");
  });

  it("serves an ICO favicon as image/x-icon", async () => {
    db.on("brandAsset.findUnique", { ...row, kind: "favicon", mime: "image/x-icon" });
    const res = await get("favicon");
    expect(res.headers.get("content-type")).toBe("image/x-icon");
    expect(res.headers.get("content-disposition")).toContain("favicon.ico");
  });

  it("404s anything that is not one of the four kinds, without touching the database", async () => {
    for (const kind of ["logo", "../settings", "..%2fsettings", "LOGO_LIGHT", "logo_light.png", "constructor", "__proto__", ""]) {
      expect((await get(kind)).status, kind).toBe(404);
    }
    expect(db.callKeys()).toEqual([]);
  });

  it("404s a kind that has no image, uncached", async () => {
    db.on("brandAsset.findUnique", null);
    const res = await get("favicon");
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("is rate limited per IP", async () => {
    for (let i = 0; i < 600; i++) expect((await get("logo_light", "", {}, "4.4.4.4")).status).toBe(200);
    expect((await get("logo_light", "", {}, "4.4.4.4")).status).toBe(429);
    expect((await get("logo_light", "", {}, "3.3.3.3")).status).toBe(200);
  });
});
