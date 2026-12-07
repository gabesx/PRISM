import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

// The operational check (kill switch + verification fingerprint) needs the real secret; it is covered against PostgreSQL.
const operational = vi.hoisted(() => ({ value: false }));
vi.mock("@/lib/oidc/googleConfig", async (orig) => ({ ...(await orig<typeof import("@/lib/oidc/googleConfig")>()), isGoogleOperational: async () => operational.value }));

const cfg = await import("./authConfig");
const { SETTING_DEFAULTS, invalidateSettingsSnapshot } = await import("@/lib/settings");
const { invalidateBrandAssetCache } = await import("@/lib/branding/cache");
const { readableSettingKeys } = await import("@/app/api/settings/config/route");

type Row = { key: string; value: string };
function store(rows: Record<string, unknown> = {}, extra: { assets?: unknown[]; terms?: unknown; privacy?: unknown } = {}) {
  invalidateSettingsSnapshot();
  invalidateBrandAssetCache();
  db.on("setting.findMany", Object.entries(rows).map(([key, v]): Row => ({ key, value: JSON.stringify(v) })));
  db.on("brandAsset.findMany", extra.assets ?? []);
  db.on("legalDocumentVersion.findFirst", (args: unknown) => {
    const type = (args as { where: { document: { type: string } } }).where.document.type;
    return (type === "terms" ? extra.terms : extra.privacy) ?? null;
  });
}

beforeEach(() => {
  db.reset();
  invalidateSettingsSnapshot();
  delete process.env.AUTH_FORCE_PASSWORD_LOGIN;
});
afterEach(() => invalidateSettingsSnapshot());

describe("separation from the generic settings API", () => {
  it("no auth/branding/registration/session/legal key is in SETTING_DEFAULTS, so /api/settings/config can neither read nor write it", () => {
    for (const d of cfg.AUTH_CONFIG_DEFS) expect(d.key in SETTING_DEFAULTS, d.key).toBe(false);
    const readable = readableSettingKeys(true);
    for (const d of cfg.AUTH_CONFIG_DEFS) expect(readable, d.key).not.toContain(d.key);
    expect(readable).not.toContain("auth.google.client_secret");
  });
});

describe("readAuthConfig", () => {
  it("defaults reproduce today's behaviour: password on, Google off, registration disabled, 7-day sessions, no idle limit", async () => {
    store();
    const c = await cfg.readAuthConfig();
    expect(c).toMatchObject({
      "auth.password_enabled": true,
      "auth.google_enabled": false,
      "registration.mode": "disabled",
      "session.idle_minutes": 0,
      "session.absolute_minutes": 10080,
      "auth.max_attempts": 5,
      "auth.attempt_window_minutes": 15,
      "auth.default_role": "user",
      "legal.require_terms_acceptance": false,
      "branding.app_name": "Performance Dashboard",
    });
  });

  it("falls back to the default for a stored value that no longer validates", async () => {
    store({ "auth.max_attempts": 9999, "branding.primary_color": "red", "registration.mode": "open-to-all" });
    const c = await cfg.readAuthConfig();
    expect(c["auth.max_attempts"]).toBe(5);
    expect(c["branding.primary_color"]).toBe("#047857");
    expect(c["registration.mode"]).toBe("disabled");
  });
});

describe("getPublicLoginConfig — public exposure", () => {
  const PRIVATE_VALUES = ["super-secret-value", "1234.apps.googleusercontent.com", "corp.example", "supervisor"];

  it("returns exactly the allow-listed shape, and no private value even when every private setting is populated", async () => {
    store(
      {
        "auth.google.client_id": "1234.apps.googleusercontent.com",
        "auth.google.client_secret": "enc:v1:aaa:bbb:ccc",
        "auth.allowed_domains": ["corp.example"],
        "auth.default_role": "user",
        "session.idle_minutes": 30,
        "legal.require_terms_acceptance": true,
        "branding.app_name": "Acme Perf",
      },
      { assets: [{ kind: "logo_light", sha256: "a".repeat(64) }] }
    );
    const pub = await cfg.getPublicLoginConfig();
    expect(Object.keys(pub).sort()).toEqual(["app", "assets", "content", "legal", "mascotAnim", "methods", "registration", "theme"]);
    expect(Object.keys(pub.app).sort()).toEqual(["footer", "name", "orgName", "subtitle"]);
    expect(Object.keys(pub.theme).sort()).toEqual(["backgroundColor", "mode", "primaryColor"]);
    expect(Object.keys(pub.methods).sort()).toEqual(["google", "password"]);
    expect(pub.app.name).toBe("Acme Perf");
    const text = JSON.stringify(pub);
    for (const v of PRIVATE_VALUES) expect(text).not.toContain(v);
    expect(text).not.toMatch(/secret|enc:v1|idle|allowed|default_role|client/i);
  });

  it("never selects asset bytes", async () => {
    store({}, { assets: [{ kind: "favicon", sha256: "b".repeat(64) }] });
    const pub = await cfg.getPublicLoginConfig();
    const call = db.calls.find((c) => c.key === "brandAsset.findMany");
    expect(call?.args[0]).toEqual({ select: { kind: true, sha256: true } });
    expect(pub.assets.favicon).toBe(`/api/public/brand/favicon?v=${"b".repeat(12)}`);
    expect(pub.assets.logoLight).toBeNull();
  });

  it("shows policy links only for versions already in force", async () => {
    store({}, { terms: { id: 1, version: 3, title: "T", effectiveAt: new Date("2026-01-01") }, privacy: null });
    const pub = await cfg.getPublicLoginConfig();
    expect(pub.legal).toEqual({ termsVersion: 3, privacyVersion: null });
  });

  it("presents the provider as operational only when the operational check says so", async () => {
    store({ "auth.google_enabled": true, "auth.google.client_id": "id.apps.googleusercontent.com" });
    operational.value = false;
    expect((await cfg.getPublicLoginConfig()).methods.google).toBe(false);
    operational.value = true;
    expect((await cfg.getPublicLoginConfig()).methods.google).toBe(true);
    operational.value = false;
  });

});

describe("AUTH_FORCE_PASSWORD_LOGIN", () => {
  it("only turns email/password back on; it enables nothing else", async () => {
    store({ "auth.password_enabled": false, "auth.google_enabled": true });
    expect((await cfg.getPublicLoginConfig()).methods).toEqual({ password: false, google: false });
    process.env.AUTH_FORCE_PASSWORD_LOGIN = "1";
    expect((await cfg.getPublicLoginConfig()).methods).toEqual({ password: true, google: false });
    process.env.AUTH_FORCE_PASSWORD_LOGIN = "true"; // only the literal "1" counts
    expect((await cfg.getPublicLoginConfig()).methods.password).toBe(false);
  });
});

describe("validators", () => {
  const v = (key: string, value: unknown) => (cfg.AUTH_CONFIG_DEFS.find((d) => d.key === key) as unknown as { validate: (x: unknown) => { ok: boolean; value?: unknown } }).validate(value);

  it("bounds the brute-force protection: it can be tuned, never switched off", () => {
    for (const bad of [0, 1, 2, 11, 5.5, "5", null, -1]) expect(v("auth.max_attempts", bad).ok, String(bad)).toBe(false);
    for (const good of [3, 5, 10]) expect(v("auth.max_attempts", good).ok).toBe(true);
    expect(v("auth.max_attempts_per_ip", 9).ok).toBe(false);
    expect(v("auth.max_attempts_per_ip", 100000).ok).toBe(false);
    expect(v("auth.attempt_window_minutes", 0).ok).toBe(false);
  });

  it("session limits: idle 0 means off, otherwise 5 minutes to 7 days; absolute 30 minutes to 30 days", () => {
    expect(v("session.idle_minutes", 0).ok).toBe(true);
    expect(v("session.idle_minutes", 4).ok).toBe(false);
    expect(v("session.idle_minutes", 30).ok).toBe(true);
    expect(v("session.absolute_minutes", 29).ok).toBe(false);
    expect(v("session.absolute_minutes", 43201).ok).toBe(false);
  });

  it("the default role can only be the least-privileged one", () => {
    expect(v("auth.default_role", "user").ok).toBe(true);
    for (const role of ["admin", "manager", "supervisor", "root"]) expect(v("auth.default_role", role).ok, role).toBe(false);
  });

  it("allowed domains: normalised, de-duplicated, no wildcards, no addresses", () => {
    expect(v("auth.allowed_domains", [" Allofresh.ID ", "allofresh.id", "allo.co"])).toEqual({ ok: true, value: ["allofresh.id", "allo.co"] });
    for (const bad of ["*.example.com", "a@b.com", "localhost", "-x.com", "x..com", "http://x.com"]) expect(v("auth.allowed_domains", [bad]).ok, bad).toBe(false);
    expect(v("auth.allowed_domains", "x.com").ok).toBe(false);
    expect(v("auth.allowed_emails", [" Pat@Gmail.com ", "pat@gmail.com", "lee@x.co"])).toEqual({ ok: true, value: ["pat@gmail.com", "lee@x.co"] });
    for (const bad of ["*@gmail.com", "gmail.com", "Pat <p@x.com>", "a@b", "a b@x.com"]) expect(v("auth.allowed_emails", [bad]).ok, bad).toBe(false);
    expect(v("auth.allowed_emails", "p@x.com").ok).toBe(false);
  });

  it("colours must be #rrggbb; text is trimmed, control characters stripped and length-bound", () => {
    expect(v("branding.primary_color", "#1A2B3C")).toEqual({ ok: true, value: "#1a2b3c" });
    expect(v("branding.primary_color", "#059669").ok).toBe(true); // the previous built-in stays valid
    // light colours are accepted too: the label on the button adapts (white or dark), the colour is not rejected or altered
    for (const light of ["#ffffff", "#ffff00", "#abcdef", "#f1f5f9"]) expect(v("branding.primary_color", light).ok, light).toBe(true);
    for (const malformed of ["green", "#fff", "rgb(0,0,0)", "#12345g"]) expect(v("branding.primary_color", malformed).ok, malformed).toBe(false);
    expect(v("branding.login_background_color", "#ffffff").ok).toBe(true); // the page background may be any colour
    for (const bad of ["red", "#fff", "url(x)", "#12345g", "javascript:1"]) expect(v("branding.primary_color", bad).ok, bad).toBe(false);
    expect(v("branding.app_name", "  Acme\u0000\n ")).toEqual({ ok: true, value: "Acme" });
    expect(v("branding.app_name", "   ").ok).toBe(false);
    expect(v("branding.app_name", "x".repeat(61)).ok).toBe(false);
  });
});

describe("updateAuthConfig", () => {
  function arm(rows: Record<string, unknown> = {}) {
    store(rows);
    db.on("setting.upsert", {});
    db.on("auditLog.create", {});
  }

  it("persists a valid change and its security audit row together, then reports what changed", async () => {
    arm();
    const res = await cfg.updateAuthConfig({ actorId: 4, patch: { "branding.app_name": "Acme", "branding.theme": "dark" } });
    expect(res).toEqual({ ok: true, changed: ["branding.app_name", "branding.theme"] });
    expect(db.callKeys().filter((k) => k !== "setting.findMany")).toEqual(["$transaction", "setting.upsert", "setting.upsert", "auditLog.create"]);
    const upsert = db.calls.find((c) => c.key === "setting.upsert")!.args[0] as { create: { value: string } };
    expect(JSON.parse(upsert.create.value)).toBe("Acme");
    const audit = (db.calls.find((c) => c.key === "auditLog.create")!.args[0] as { data: Record<string, string | number> }).data;
    expect(audit).toMatchObject({ userId: 4, action: "branding.changed", category: "security", resourceType: "auth_config" });
    expect(JSON.parse(audit.beforeState as string)).toEqual({ "branding.app_name": "Performance Dashboard", "branding.theme": "light" });
    expect(JSON.parse(audit.afterState as string)).toEqual({ "branding.app_name": "Acme", "branding.theme": "dark" });
  });

  it("writes nothing when the value is unchanged", async () => {
    arm({ "branding.app_name": "Acme" });
    expect(await cfg.updateAuthConfig({ actorId: 4, patch: { "branding.app_name": "Acme" } })).toEqual({ ok: true, changed: [] });
    expect(db.callKeys()).not.toContain("$transaction");
  });

  it("rejects the whole patch, writing nothing, on an unknown key, an invalid value, or a setting nothing enforces yet", async () => {
    arm();
    const res = await cfg.updateAuthConfig({
      actorId: 4,
      patch: { "branding.app_name": "Fine", "nope.key": 1, "branding.primary_color": "red", "auth.google_enabled": true, "auth.google.verified_at": "2026-01-01" },
    });
    expect(res).toMatchObject({ ok: false, status: 422 });
    expect(Object.keys((res as { errors: object }).errors).sort()).toEqual(["auth.google.verified_at", "branding.primary_color", "nope.key"]);
    expect(db.callKeys()).not.toContain("$transaction");
  });
});
