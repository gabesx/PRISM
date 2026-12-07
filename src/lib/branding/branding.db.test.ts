import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import { makePng } from "./testImages";

/** A PNG of random pixels: incompressible, so its size is predictable (about 3 bytes a pixel). */
const noisePng = (side: number) => sharp(randomBytes(side * side * 3), { raw: { width: side, height: side, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer();

// Real tables, throwaway database only (see docs/auth-foundation.md).
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the branding database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const { prisma } = await import("@/lib/db");
const { saveBranding } = await import("./save");
const { getPublicLoginConfig, readAuthConfig } = await import("@/lib/config/authConfig");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");
const { invalidateBrandAssetCache } = await import("./cache");

const tag = randomBytes(4).toString("hex");
let adminId: number;

const reset = async () => {
  await prisma.brandAsset.deleteMany();
  await prisma.setting.deleteMany({ where: { key: { startsWith: "branding." } } });
  invalidateSettingsSnapshot();
  invalidateBrandAssetCache();
};

beforeAll(async () => {
  adminId = (await prisma.user.create({ data: { name: `brand-${tag}`, email: `brand-${tag}@example.test`, passwordHash: "x", role: "admin" } })).id;
  await reset();
});
afterAll(async () => {
  await reset();
  await prisma.auditLog.deleteMany({ where: { userId: adminId } });
  await prisma.user.deleteMany({ where: { id: adminId } });
  await prisma.$disconnect();
});

describe("saveBranding on real tables", () => {
  it("persists settings and an image together, with audit rows, and the login config reflects it", async () => {
    const png = makePng(240, 90);
    const res = await saveBranding({ actorId: adminId, patch: { "branding.app_name": "Acme Perf", "branding.primary_color": "#112233" }, uploads: { logo_light: { bytes: png, mime: "image/png" } }, remove: [] });
    expect(res).toEqual({ ok: true, changed: ["branding.app_name", "branding.primary_color", "logo_light"] });

    const row = await prisma.brandAsset.findUniqueOrThrow({ where: { kind: "logo_light" } });
    // the stored file is the re-encoded one, and the row describes exactly those bytes
    const stored = Buffer.from(row.data);
    expect(stored.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    expect(row).toMatchObject({ mime: "image/png", width: 240, height: 90, byteSize: stored.length, updatedBy: adminId });
    expect(row.sha256).toBe(createHash("sha256").update(stored).digest("hex"));

    const cfg = await readAuthConfig();
    expect(cfg["branding.app_name"]).toBe("Acme Perf");
    const pub = await getPublicLoginConfig();
    expect(pub.app.name).toBe("Acme Perf");
    expect(pub.assets.logoLight).toBe(`/api/public/brand/logo_light?v=${row.sha256.slice(0, 12)}`);

    const audit = await prisma.auditLog.findMany({ where: { userId: adminId, category: "security", action: "branding.changed" }, orderBy: { id: "asc" } });
    expect(audit.map((a) => a.resourceType)).toEqual(["auth_config", "brand_asset"]);
    expect(audit[1].afterState).not.toContain(stored.toString("base64").slice(0, 30));
  });

  it("replacing an image changes its hash (so its cache-busting URL), and removing it deletes the row", async () => {
    const before = (await prisma.brandAsset.findUniqueOrThrow({ where: { kind: "logo_light" } })).sha256;
    await saveBranding({ actorId: adminId, patch: {}, uploads: { logo_light: { bytes: makePng(300, 100), mime: "image/png" } }, remove: [] });
    const after = (await prisma.brandAsset.findUniqueOrThrow({ where: { kind: "logo_light" } })).sha256;
    expect(after).not.toBe(before);
    await saveBranding({ actorId: adminId, patch: {}, uploads: {}, remove: ["logo_light"] });
    expect(await prisma.brandAsset.findUnique({ where: { kind: "logo_light" } })).toBeNull();
    expect((await getPublicLoginConfig()).assets.logoLight).toBeNull();
  });

  it("is atomic: when the audit row cannot be written, neither the setting nor the image is saved", async () => {
    await reset();
    await expect(
      saveBranding({ actorId: 2_000_000_000, patch: { "branding.app_name": "Must not persist" }, uploads: { favicon: { bytes: makePng(32, 32), mime: "image/png" } }, remove: [] })
    ).rejects.toThrow();
    expect(await prisma.setting.findUnique({ where: { key: "branding.app_name" } })).toBeNull();
    expect(await prisma.brandAsset.count()).toBe(0);
  });

  it("an invalid value or file saves nothing at all", async () => {
    await reset();
    const res = await saveBranding({ actorId: adminId, patch: { "branding.app_name": "Fine", "branding.primary_color": "#ffff00" }, uploads: { logo_dark: { bytes: Buffer.from("<svg/>"), mime: "image/svg+xml" } }, remove: [] });
    expect(res.ok).toBe(false);
    expect(await prisma.setting.count({ where: { key: { startsWith: "branding." } } })).toBe(0);
    expect(await prisma.brandAsset.count()).toBe(0);
  });

  it("with nothing saved the login config is the built-in one", async () => {
    await reset();
    const pub = await getPublicLoginConfig();
    expect(pub.app).toEqual({ name: "Performance Dashboard", subtitle: "Sign in to continue", orgName: "", footer: "Allofresh · Performance Module" });
    expect(pub.theme).toEqual({ mode: "light", primaryColor: "#047857", backgroundColor: "#f1f5f9" });
    expect(pub.assets).toEqual({ logoLight: null, logoDark: null, favicon: null, loginBackground: null, loginMascot: null });
  });
});

describe("login mascot: size limit and animation", () => {
  it("defaults to 5 MB: a 2 MB sheet (over the old 1 MB limit) is accepted, a 6 MB one is refused", async () => {
    await reset();
    const two = await noisePng(850); // ~2.2 MB
    const ok = await saveBranding({ actorId: adminId, patch: {}, uploads: { login_mascot: { bytes: two, mime: "image/png" } }, remove: [] });
    expect(ok).toEqual({ ok: true, changed: ["login_mascot"] });
    const six = await noisePng(1450); // ~6.3 MB
    const refused = await saveBranding({ actorId: adminId, patch: {}, uploads: { login_mascot: { bytes: six, mime: "image/png" } }, remove: [] });
    expect(refused).toMatchObject({ ok: false, errors: { login_mascot: expect.stringMatching(/limit is 5120 KB/) } });
  });

  it("raising the limit and uploading the bigger file works in one save; the limit is validated and audited", async () => {
    await reset();
    const six = await noisePng(1450);
    const res = await saveBranding({ actorId: adminId, patch: { "branding.mascot_max_mb": 8 }, uploads: { login_mascot: { bytes: six, mime: "image/png" } }, remove: [] });
    expect(res).toEqual({ ok: true, changed: ["branding.mascot_max_mb", "login_mascot"] });
    expect((await readAuthConfig())["branding.mascot_max_mb"]).toBe(8);
    for (const bad of [0, 17, 2.5, "8", null]) {
      const r = await saveBranding({ actorId: adminId, patch: { "branding.mascot_max_mb": bad }, uploads: {}, remove: [] });
      expect(r.ok, String(bad)).toBe(false);
    }
    const audit = await prisma.auditLog.findMany({ where: { userId: adminId, action: "branding.changed" }, orderBy: { id: "desc" }, take: 5 });
    expect(audit.some((a) => (a.afterState ?? "").includes("branding.mascot_max_mb"))).toBe(true);
  });

  it("a lowered limit applies to the very same save", async () => {
    await reset();
    const two = await noisePng(850);
    const res = await saveBranding({ actorId: adminId, patch: { "branding.mascot_max_mb": 1 }, uploads: { login_mascot: { bytes: two, mime: "image/png" } }, remove: [] });
    expect(res).toMatchObject({ ok: false, errors: { login_mascot: expect.stringMatching(/limit is 1024 KB/) } });
    expect(await prisma.brandAsset.count()).toBe(0);
    expect(await prisma.setting.count({ where: { key: "branding.mascot_max_mb" } })).toBe(0); // nothing half-saved
  });

  it("the other images keep their built-in limits whatever the mascot limit is", async () => {
    await reset();
    const big = await noisePng(850);
    const res = await saveBranding({ actorId: adminId, patch: { "branding.mascot_max_mb": 16 }, uploads: { login_background: { bytes: big, mime: "image/png" } }, remove: [] });
    expect(res).toMatchObject({ ok: false, errors: { login_background: expect.stringMatching(/limit is 1024 KB/) } });
  });

  it("the public login config carries the animation only when it is on, a mascot exists and the clips fit; the cap never leaks", async () => {
    await reset();
    await saveBranding({ actorId: adminId, patch: { "branding.mascot_anim_enabled": true }, uploads: {}, remove: [] });
    expect((await getPublicLoginConfig()).mascotAnim).toBeNull(); // no picture yet
    const sheet = await sharp({ create: { width: 1536, height: 2288, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    await saveBranding({ actorId: adminId, patch: { "branding.mascot_max_mb": 7 }, uploads: { login_mascot: { bytes: sheet, mime: "image/png" } }, remove: [] });
    const pub = await getPublicLoginConfig();
    expect(pub.mascotAnim).toEqual({ columns: 8, rows: 11, fps: 6, width: 1536, height: 2288, idle: { row: 0, frames: 6 }, action: { row: 3, frames: 4 } });
    expect(JSON.stringify(pub)).not.toContain("max_mb");
    await saveBranding({ actorId: adminId, patch: { "branding.mascot_anim_idle_row": 20 }, uploads: {}, remove: [] });
    expect((await getPublicLoginConfig()).mascotAnim).toBeNull(); // does not fit the grid: plain picture, not a broken one
  });
});
