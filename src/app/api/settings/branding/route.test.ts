import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createCookieJar, createPrismaMock } from "@/test/harness";
import { testUser } from "@/lib/performance/test-fixtures";
import { makeIco, makeJpeg, makePng } from "@/lib/branding/testImages";

process.env.SESSION_SECRET = "test-secret-please-ignore";

const jar = createCookieJar();
const db = createPrismaMock();
vi.mock("next/headers", () => ({ cookies: async () => jar.api }));
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const { GET, POST } = await import("./route");
const { createSession } = await import("@/lib/auth");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");
const { invalidateBrandAssetCache } = await import("@/lib/branding/cache");

async function signIn(role: string) {
  db.on("user.findFirst", testUser({ id: 9, role }));
  await createSession(9, 0);
  db.calls.length = 0; // signing in is set-up (it writes a session row), not part of what each test asserts
}

function post(fields: unknown, files: Record<string, { bytes: Uint8Array; type: string; name?: string }> = {}, extra: Record<string, string> = {}) {
  const form = new FormData();
  if (fields !== undefined) form.set("fields", typeof fields === "string" ? fields : JSON.stringify(fields));
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  for (const [kind, f] of Object.entries(files)) form.set(kind, new File([f.bytes as BlobPart], f.name ?? `${kind}.bin`, { type: f.type }));
  return POST(new NextRequest("http://localhost/api/settings/branding", { method: "POST", body: form }));
}

const writes = () => db.callKeys().filter((k) => /\.(upsert|deleteMany|create)$/.test(k) || k === "$transaction");

beforeEach(() => {
  jar.store.clear();
  db.reset();
  invalidateSettingsSnapshot();
  invalidateBrandAssetCache();
  db.on("setting.findMany", []);
  db.on("brandAsset.findMany", []);
  db.on("setting.upsert", {});
  db.on("brandAsset.upsert", {});
  db.on("brandAsset.deleteMany", {});
  db.on("auditLog.create", {});
});

describe("access control", () => {
  it.each(["manager", "supervisor", "user"])("%s cannot read or change branding", async (role) => {
    await signIn(role);
    expect((await GET()).status).toBe(403);
    expect((await post({ "branding.app_name": "Hacked" })).status).toBe(403);
    expect(writes()).toEqual([]);
  });

  it("a signed-out request is refused too", async () => {
    expect((await GET()).status).toBe(403);
    expect((await post({ "branding.app_name": "x" })).status).toBe(403);
    expect(writes()).toEqual([]);
  });

  it("an admin can", async () => {
    await signIn("admin");
    expect((await GET()).status).toBe(200);
    expect((await post({ "branding.app_name": "Acme" })).status).toBe(200);
  });

  it("is not a way into other configuration: only branding.* keys are accepted", async () => {
    await signIn("admin");
    for (const key of ["auth.google_enabled", "auth.password_enabled", "registration.mode", "session.idle_minutes", "auth.google.client_secret", "jira.api_token"]) {
      const res = await post({ [key]: key.includes("enabled") ? false : "x" });
      expect(res.status, key).toBe(422);
      expect((await res.json()).errors[key]).toBeTruthy();
    }
    expect(writes()).toEqual([]);
  });
});

describe("GET", () => {
  it("returns the values, the built-in defaults, which are saved, and image metadata — never image bytes", async () => {
    await signIn("admin");
    db.on("setting.findMany", [{ key: "branding.app_name", value: JSON.stringify("Acme") }]);
    db.on("brandAsset.findMany", [{ kind: "logo_light", mime: "image/png", width: 10, height: 10, byteSize: 99, sha256: "a".repeat(64) }]);
    invalidateSettingsSnapshot(); // signing in already read (and cached) the settings
    const body = await (await GET()).json();
    expect(body.values["branding.app_name"]).toBe("Acme");
    expect(body.defaults["branding.app_name"]).toBe("Performance Dashboard");
    expect(body.saved["branding.app_name"]).toBe(true);
    expect(body.saved["branding.subtitle"]).toBe(false);
    expect(body.assets).toEqual([{ kind: "logo_light", mime: "image/png", width: 10, height: 10, bytes: 99, url: `/api/public/brand/logo_light?v=${"a".repeat(12)}` }]);
    expect(Object.keys(body.values).every((k) => k.startsWith("branding."))).toBe(true);
    expect(db.calls.find((c) => c.key === "brandAsset.findMany")?.args[0]).toEqual({ select: { kind: true, mime: true, width: true, height: true, byteSize: true, sha256: true } });
  });
});

describe("saving settings", () => {
  it("persists a valid change with a security audit row, in one transaction", async () => {
    await signIn("admin");
    const res = await post({ "branding.app_name": "Acme Perf", "branding.primary_color": "#112233", "branding.org_name": "Acme" });
    expect(await res.json()).toEqual({ success: true, changed: ["branding.app_name", "branding.primary_color", "branding.org_name"] });
    expect(db.callKeys()).toContain("$transaction");
    const audit = (db.calls.find((c) => c.key === "auditLog.create")!.args[0] as { data: Record<string, string | number> }).data;
    expect(audit).toMatchObject({ userId: 9, action: "branding.changed", category: "security" });
    expect(JSON.parse(audit.afterState as string)).toEqual({ "branding.app_name": "Acme Perf", "branding.primary_color": "#112233", "branding.org_name": "Acme" });
  });

  it("reports per-field errors and writes nothing when any value is invalid", async () => {
    await signIn("admin");
    const res = await post({ "branding.app_name": "Fine", "branding.primary_color": "#12345g", "branding.theme": "neon", "branding.org_name": "x".repeat(81) });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(Object.keys(body.errors).sort()).toEqual(["branding.org_name", "branding.primary_color", "branding.theme"]);
    expect(writes()).toEqual([]);
  });

  it("an empty save changes nothing", async () => {
    await signIn("admin");
    expect(await (await post({})).json()).toEqual({ success: true, changed: [] });
    expect(writes()).toEqual([]);
  });

  it("rejects malformed requests", async () => {
    await signIn("admin");
    expect((await post("not json")).status).toBe(400);
    expect((await post([1, 2])).status).toBe(400);
    expect((await post({}, {}, { remove: JSON.stringify(["logo_light", "../../etc/passwd"]) })).status).toBe(400);
    expect((await post({}, {}, { remove: "{}" })).status).toBe(400);
    expect(writes()).toEqual([]);
  });

  it("refuses an oversized request outright", async () => {
    await signIn("admin");
    const req = new NextRequest("http://localhost/api/settings/branding", { method: "POST", headers: { "content-length": String(21 * 1024 * 1024) }, body: new FormData() });
    expect((await POST(req)).status).toBe(413);
  });
});

describe("saving images", () => {
  it("stores a valid logo: verified type and dimensions, bytes in brand_assets, hash — not bytes — in the audit row", async () => {
    await signIn("admin");
    const png = makePng(200, 80);
    const res = await post({}, { logo_light: { bytes: png, type: "image/png", name: "logo.png" } });
    expect(await res.json()).toEqual({ success: true, changed: ["logo_light"] });
    const upsert = db.calls.find((c) => c.key === "brandAsset.upsert")!.args[0] as { create: Record<string, unknown> };
    const stored = Buffer.from(upsert.create.data as Buffer);
    // what is stored is the re-encoded file (metadata dropped), and the row describes exactly those bytes
    expect(upsert.create).toMatchObject({ kind: "logo_light", mime: "image/png", width: 200, height: 80, byteSize: stored.length, updatedBy: 9 });
    expect(upsert.create.sha256).toBe(createHash("sha256").update(stored).digest("hex"));
    expect(stored.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const audit = (db.calls.find((c) => c.key === "auditLog.create")!.args[0] as { data: Record<string, string> }).data;
    expect(audit).toMatchObject({ action: "branding.changed", resourceType: "brand_asset", resourceId: "logo_light" });
    expect(JSON.parse(audit.afterState).logo_light).toMatchObject({ mime: "image/png", width: 200, height: 80, bytes: stored.length });
    expect(audit.afterState).not.toContain(stored.toString("base64").slice(0, 40));
  });

  it("saves settings and images together or not at all: one bad file means nothing is written", async () => {
    await signIn("admin");
    const res = await post(
      { "branding.app_name": "Acme" },
      { logo_light: { bytes: makePng(64, 64), type: "image/png" }, favicon: { bytes: Buffer.from("<svg onload=alert(1)>"), type: "image/png" } }
    );
    expect(res.status).toBe(422);
    expect(Object.keys((await res.json()).errors)).toEqual(["favicon"]);
    expect(writes()).toEqual([]);
  });

  it.each([
    ["an SVG", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), "image/svg+xml"],
    ["HTML named .png", Buffer.from("<html><script>alert(1)</script></html>"), "image/png"],
    ["a PNG declared as JPEG", makePng(64, 64), "image/jpeg"],
    ["a PNG with a script appended", Buffer.concat([makePng(64, 64), Buffer.from("<script>alert(1)</script>")]), "image/png"],
    ["a JPEG too wide", makeJpeg(5000, 100), "image/jpeg"],
    ["an empty-looking tiny image", makePng(4, 4), "image/png"],
  ])("refuses %s, saving nothing", async (_n, bytes, type) => {
    await signIn("admin");
    const res = await post({}, { logo_dark: { bytes, type, name: "x.png" } });
    expect(res.status).toBe(422);
    expect((await res.json()).errors.logo_dark).toBeTruthy();
    expect(writes()).toEqual([]);
  });

  it("refuses an oversized file before reading it, and a non-square or wrong-format favicon", async () => {
    await signIn("admin");
    const big = new Uint8Array(600 * 1024);
    const r1 = await post({}, { logo_light: { bytes: big, type: "image/png" } });
    expect(r1.status).toBe(422);
    expect((await r1.json()).errors.logo_light).toMatch(/limit is 512 KB/);
    expect((await post({}, { favicon: { bytes: makePng(32, 64), type: "image/png" } })).status).toBe(422);
    expect((await post({}, { favicon: { bytes: makeJpeg(32, 32), type: "image/jpeg" } })).status).toBe(422);
    expect((await post({}, { favicon: { bytes: makeIco(32), type: "image/x-icon" } })).status).toBe(200);
  });

  it("removes an image, and refuses to upload and remove the same one", async () => {
    await signIn("admin");
    db.on("brandAsset.findMany", [{ kind: "logo_dark", mime: "image/png", byteSize: 5, width: 20, height: 20, sha256: "b".repeat(64) }]);
    expect(await (await post({}, {}, { remove: JSON.stringify(["logo_dark"]) })).json()).toEqual({ success: true, changed: ["logo_dark"] });
    expect(db.callKeys()).toContain("brandAsset.deleteMany");
    db.calls.length = 0;
    const clash = await post({}, { logo_dark: { bytes: makePng(64, 64), type: "image/png" } }, { remove: JSON.stringify(["logo_dark"]) });
    expect(clash.status).toBe(422);
    expect(writes()).toEqual([]);
  });

  it("removing an image that is not there is a no-op", async () => {
    await signIn("admin");
    expect(await (await post({}, {}, { remove: JSON.stringify(["favicon"]) })).json()).toEqual({ success: true, changed: [] });
    expect(writes()).toEqual([]);
  });
});
