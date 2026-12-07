import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the auth foundation database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const { prisma } = await import("@/lib/db");
const { recordSecurityEvent, listSecurityEvents, securityEventWhere } = await import("@/lib/audit/security");
const { getPublicLoginConfig, readAuthConfig, updateAuthConfig } = await import("./authConfig");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");

const tag = randomBytes(4).toString("hex");
let adminId: number;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

beforeAll(async () => {
  adminId = (await prisma.user.create({ data: { name: `found-${tag}`, email: `found-${tag}@example.test`, passwordHash: "x", role: "admin" } })).id;
  await prisma.setting.deleteMany({ where: { key: { startsWith: "branding." } } });
  invalidateSettingsSnapshot();
});
afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { userId: adminId } });
  await prisma.brandAsset.deleteMany();
  await prisma.setting.deleteMany({ where: { key: { startsWith: "branding." } } });
  await prisma.user.deleteMany({ where: { id: adminId } });
  await prisma.$disconnect();
});

describe("users", () => {
  it("existing-style accounts are unaffected: status defaults to active", async () => {
    expect((await prisma.user.findUniqueOrThrow({ where: { id: adminId } })).status).toBe("active");
  });

  it("accepts a NULL password hash (SSO-only / pending) and keeps an existing hash byte for byte", async () => {
    const sso = await prisma.user.create({ data: { name: "sso", email: `sso-${tag}@example.test`, passwordHash: null, status: "pending" } });
    expect(sso.passwordHash).toBeNull();
    const kept = await prisma.user.create({ data: { name: "kept", email: `kept-${tag}@example.test`, passwordHash: "$2b$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234" } });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: kept.id } })).passwordHash).toBe("$2b$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234");
    await prisma.user.deleteMany({ where: { id: { in: [sso.id, kept.id] } } });
  });

  it("rejects a status outside active | pending | rejected", async () => {
    await expect(prisma.user.create({ data: { name: "bad", email: `bad-${tag}@example.test`, passwordHash: "x", status: "suspended" } })).rejects.toThrow(/users_status_check/);
  });
});

describe("one audit trail", () => {
  it("existing rows keep category 'general'; security rows are found alongside legacy auth.* / users.* rows; analytics rows are not", async () => {
    await prisma.auditLog.create({ data: { userId: adminId, action: "auth.login", details: "{}" } }); // pre-existing shape
    await prisma.auditLog.create({ data: { userId: adminId, action: "settings.updated", details: "{}" } });
    await recordSecurityEvent({ actorId: adminId, action: "auth.session_policy_changed", resourceType: "auth_config", resourceId: "session.idle_minutes", before: { "session.idle_minutes": 0 }, after: { "session.idle_minutes": 30, client_secret: "s3cret" } });
    expect((await prisma.auditLog.findFirstOrThrow({ where: { action: "auth.login", userId: adminId } })).category).toBe("general");

    const found = await prisma.auditLog.findMany({ where: { AND: [securityEventWhere(), { userId: adminId }] }, orderBy: { id: "asc" } });
    expect(found.map((r) => r.action)).toEqual(["auth.login", "auth.session_policy_changed"]);

    const view = await listSecurityEvents({ limit: 5 });
    const mine = view.find((e) => e.action === "auth.session_policy_changed")!;
    expect(mine.after).toEqual({ "session.idle_minutes": 30, client_secret: "[redacted]" });
    expect(JSON.stringify(view)).not.toContain("s3cret");
    expect(view.some((e) => e.action === "settings.updated")).toBe(false);
  });
});

describe("branding assets are bounded by the database", () => {
  const row = (over: Record<string, unknown> = {}) => ({ kind: "logo_light", mime: "image/png", width: 1, height: 1, byteSize: PNG.length, sha256: "a".repeat(64), data: PNG, ...over });

  it("stores a valid raster asset", async () => {
    await prisma.brandAsset.upsert({ where: { kind: "logo_light" }, update: row(), create: row() });
    expect(await prisma.brandAsset.count()).toBeGreaterThanOrEqual(1);
  });

  it.each([
    ["an unknown kind", { kind: "banner" }, /brand_assets_kind_check/],
    ["SVG", { mime: "image/svg+xml" }, /brand_assets_mime_check|value too long/],
    ["a size that does not match the bytes", { byteSize: 5 }, /brand_assets_size_check/],
    ["more than 1 MB", { byteSize: 1_048_577, data: Buffer.alloc(1_048_577, 1) }, /brand_assets_size_check/],
    ["absurd dimensions", { width: 100000 }, /brand_assets_dimensions_check/],
    ["empty data", { byteSize: 0, data: Buffer.alloc(0) }, /brand_assets_size_check/],
  ])("rejects %s", async (_n, over, re) => {
    await expect(prisma.brandAsset.create({ data: row({ kind: "favicon", ...over }) as never })).rejects.toThrow(re);
  });
});

describe("configuration persistence", () => {
  it("round-trips a change through the real tables, with a security audit row, and publishes it on the public config", async () => {
    const res = await updateAuthConfig({ actorId: adminId, patch: { "branding.app_name": "Acme Perf", "branding.primary_color": "#112233" } });
    expect(res.ok).toBe(true);
    expect((await readAuthConfig())["branding.app_name"]).toBe("Acme Perf");
    const pub = await getPublicLoginConfig();
    expect(pub.app.name).toBe("Acme Perf");
    expect(pub.theme.primaryColor).toBe("#112233");
    expect(pub.assets.logoLight).toMatch(/^\/api\/public\/brand\/logo_light\?v=a{12}$/);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { userId: adminId, action: "branding.changed" } });
    expect(audit.category).toBe("security");
    expect(JSON.parse(audit.afterState!)).toEqual({ "branding.app_name": "Acme Perf", "branding.primary_color": "#112233" });
  });

  it("is atomic: when the audit row cannot be written, the setting is not changed either", async () => {
    const before = (await readAuthConfig())["branding.org_name"];
    await expect(updateAuthConfig({ actorId: 2_000_000_000, patch: { "branding.org_name": "Should not persist" } })).rejects.toThrow();
    invalidateSettingsSnapshot();
    expect((await readAuthConfig())["branding.org_name"]).toBe(before);
    expect(await prisma.setting.findUnique({ where: { key: "branding.org_name" } })).toBeNull();
  });
});
