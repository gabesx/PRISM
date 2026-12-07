import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createPrismaMock } from "@/test/harness";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const { GET } = await import("./route");
const { resetRateLimitMemory } = await import("@/lib/rateLimit");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");
const { invalidateBrandAssetCache } = await import("@/lib/branding/cache");

const get = (ip = "9.9.9.9") => GET(new NextRequest("http://localhost/api/public/login-config", { headers: { "x-forwarded-for": ip } }));

beforeEach(() => {
  db.reset();
  invalidateSettingsSnapshot();
  invalidateBrandAssetCache();
  resetRateLimitMemory();
  db.on("setting.findMany", [
    { key: "auth.google.client_secret", value: JSON.stringify("enc:v1:a:b:c") },
    { key: "branding.app_name", value: JSON.stringify("Acme") },
  ]);
  db.on("brandAsset.findMany", []);
  db.on("legalDocumentVersion.findFirst", null);
});

describe("GET /api/public/login-config", () => {
  it("serves the public subset without a session, uncached, and without any secret", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.config.app.name).toBe("Acme");
    expect(JSON.stringify(body)).not.toMatch(/secret|enc:v1/i);
  });

  it("is rate limited per IP", async () => {
    for (let i = 0; i < 120; i++) expect((await get("7.7.7.7")).status).toBe(200);
    const blocked = await get("7.7.7.7");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBe("60");
    expect((await get("8.8.8.8")).status).toBe(200);
  });

  it("answers 503 without naming the failure when the database is unavailable", async () => {
    db.on("setting.findMany", () => {
      throw new Error('relation "settings" does not exist at postgres://user:pw@db');
    });
    const res = await get("6.6.6.6");
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toMatch(/relation|postgres|pw/);
  });
});
