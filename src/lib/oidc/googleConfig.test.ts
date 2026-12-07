import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));
process.env.SETTINGS_ENCRYPTION_KEY = "unit-test-encryption-key-0123456789";

const cfg = await import("./googleConfig");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");
const { encryptSecret } = await import("@/lib/secretBox");

const ID = "1234567890-abc.apps.googleusercontent.com";
const SECRET = "GOCSPX-unit-test-secret-0123456789";
const NOW = new Date("2026-11-02T08:00:00.000Z");
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString();

/** Settings as the database would hold them. */
function store(rows: Record<string, unknown>) {
  invalidateSettingsSnapshot();
  db.on("setting.findMany", Object.entries(rows).map(([key, v]) => ({ key, value: JSON.stringify(v) })));
}
const secretRow = { "auth.google.client_secret": encryptSecret(SECRET) };
const full = { "auth.google.client_id": ID, ...secretRow, "auth.allowed_domains": ["example.com"] };
const provider = (domains = ["example.com"], over: Partial<{ clientId: string; clientSecret: string; redirectUri: string }> = {}) => ({ clientId: ID, clientSecret: SECRET, allowedDomains: domains, redirectUri: "http://localhost:3000/api/auth/google/callback", ...over });

beforeEach(() => {
  db.reset();
  invalidateSettingsSnapshot();
  process.env.APP_PUBLIC_URL = "http://localhost:3000";
  process.env.SETTINGS_ENCRYPTION_KEY = "unit-test-encryption-key-0123456789";
  db.on("setting.upsert", {});
  db.on("setting.deleteMany", { count: 0 });
  db.on("auditLog.create", {});
  db.on("user.findMany", []); // the administrator-access guard reads the admins
});

describe("the public URL and the redirect URI (never from a request's Host)", () => {
  it.each([
    ["https://performance.tailcbaf64.ts.net", "https://performance.tailcbaf64.ts.net"],
    ["https://performance.tailcbaf64.ts.net/", "https://performance.tailcbaf64.ts.net"],
    ["http://localhost:3000", "http://localhost:3000"],
    ["http://127.0.0.1:3101", "http://127.0.0.1:3101"],
  ])("accepts %s", (raw, origin) => {
    expect(cfg.appPublicUrl({ APP_PUBLIC_URL: raw } as never)).toBe(origin);
    expect(cfg.googleRedirectUri({ APP_PUBLIC_URL: raw } as never)).toBe(`${origin}/api/auth/google/callback`);
  });
  it.each([undefined, "", "   ", "http://performance.example", "ftp://x.test", "https://user:pw@x.test", "https://x.test/path", "https://x.test/?a=1", "https://x.test/#frag", "javascript:alert(1)", "not a url", "//x.test"])("rejects %j", (raw) => {
    expect(cfg.appPublicUrl({ APP_PUBLIC_URL: raw } as never)).toBeNull();
    expect(cfg.googleRedirectUri({ APP_PUBLIC_URL: raw } as never)).toBeNull();
  });
});

describe("the fingerprint", () => {
  const base = cfg.providerFingerprint(provider());
  it("is stable, and independent of the order of the allowed domains", () => {
    expect(cfg.providerFingerprint(provider())).toBe(base);
    expect(cfg.providerFingerprint(provider(["b.com", "a.com"]))).toBe(cfg.providerFingerprint(provider(["a.com", "b.com"])));
  });
  it.each([
    ["the client ID", provider(["example.com"], { clientId: "9999-other.apps.googleusercontent.com" })],
    ["the client secret", provider(["example.com"], { clientSecret: "GOCSPX-a-different-secret-0123456" })],
    ["the redirect URI", provider(["example.com"], { redirectUri: "https://other.example/api/auth/google/callback" })],
    ["the allowed domains", provider(["example.com", "example.org"])],
    ["removing the domain restriction", provider([])],
  ])("changes when %s changes", (_n, other) => {
    expect(cfg.providerFingerprint(other)).not.toBe(base);
  });
  it("does not contain the secret", () => {
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(base).not.toContain(SECRET);
  });
});

describe("the provider's state", () => {
  const fp = () => cfg.providerFingerprint(provider());
  it("unconfigured, with what is missing", async () => {
    store({});
    expect(await cfg.getGoogleProviderState(NOW)).toMatchObject({ state: "unconfigured", missing: ["client_id", "client_secret"], secretSaved: false });
    store({ "auth.google.client_id": ID });
    expect((await cfg.getGoogleProviderState(NOW)).missing).toEqual(["client_secret"]);
    delete process.env.APP_PUBLIC_URL;
    store(full);
    expect((await cfg.getGoogleProviderState(NOW)).missing).toEqual(["public_url"]);
  });

  it("configured: complete but never verified", async () => {
    store(full);
    expect(await cfg.getGoogleProviderState(NOW)).toMatchObject({ state: "configured", verifiedAt: null, missing: [] });
  });

  it("verified: a verification whose fingerprint matches the current configuration, within the freshness period", async () => {
    store({ ...full, "auth.google.verified_at": day(-5), "auth.google.verified_fingerprint": fp(), "auth.google.verified_by": 3 });
    const s = await cfg.getGoogleProviderState(NOW);
    expect(s).toMatchObject({ state: "verified", verifiedBy: 3, verifiedAt: day(-5), reason: null });
    expect(s.verificationExpiresAt).toBe(day(-5 + cfg.VERIFICATION_MAX_AGE_DAYS));
  });

  it("stale when the verification is older than the freshness policy (30 days)", async () => {
    store({ ...full, "auth.google.verified_at": day(-31), "auth.google.verified_fingerprint": fp(), "auth.google.verified_by": 3 });
    expect(await cfg.getGoogleProviderState(NOW)).toMatchObject({ state: "stale", reason: "verification_expired" });
    store({ ...full, "auth.google.verified_at": day(-29), "auth.google.verified_fingerprint": fp(), "auth.google.verified_by": 3 });
    expect((await cfg.getGoogleProviderState(NOW)).state).toBe("verified");
  });

  it("stale when the configuration no longer matches the verification, even if nothing cleared it (a database edit, a changed public URL)", async () => {
    store({ ...full, "auth.google.verified_at": day(-1), "auth.google.verified_fingerprint": cfg.providerFingerprint(provider(["other.com"])), "auth.google.verified_by": 3 });
    expect(await cfg.getGoogleProviderState(NOW)).toMatchObject({ state: "stale", reason: "configuration_changed" });
    store({ ...full, "auth.google.verified_at": day(-1), "auth.google.verified_fingerprint": fp(), "auth.google.verified_by": 3 });
    process.env.APP_PUBLIC_URL = "https://moved.example";
    expect(await cfg.getGoogleProviderState(NOW)).toMatchObject({ state: "stale", reason: "configuration_changed" });
  });

  it("a verification with no fingerprint is never 'verified'", async () => {
    store({ ...full, "auth.google.verified_at": day(-1) });
    expect((await cfg.getGoogleProviderState(NOW)).state).toBe("stale");
  });

  it("failed: the most recent test failed, and says which code", async () => {
    store({ ...full, "auth.google.last_test_failed_at": day(-1), "auth.google.last_test_failure": "email_unverified" });
    expect(await cfg.getGoogleProviderState(NOW)).toMatchObject({ state: "failed", lastFailure: { code: "email_unverified" } });
  });

  it("a success newer than the last failure is verified, not failed; a failure newer than the success is failed", async () => {
    const verified = { ...full, "auth.google.verified_at": day(-1), "auth.google.verified_fingerprint": fp(), "auth.google.verified_by": 3 };
    store({ ...verified, "auth.google.last_test_failed_at": day(-2), "auth.google.last_test_failure": "id_token_invalid" });
    expect((await cfg.getGoogleProviderState(NOW)).state).toBe("verified");
    store({ ...verified, "auth.google.last_test_failed_at": day(-0.5), "auth.google.last_test_failure": "id_token_invalid" });
    expect((await cfg.getGoogleProviderState(NOW)).state).toBe("failed");
  });

  it("warns, clearly, when no domain restriction is set", async () => {
    store({ "auth.google.client_id": ID, ...secretRow });
    const s = await cfg.getGoogleProviderState(NOW);
    expect(s.warnings.join(" ")).toMatch(/No allowed domains .* any Google account may attempt to sign in/);
    store(full);
    expect((await cfg.getGoogleProviderState(NOW)).warnings).toEqual([]);
  });

  it("never returns the secret, only whether one is saved", async () => {
    store(full);
    const s = await cfg.getGoogleProviderState(NOW);
    expect(JSON.stringify(s)).not.toContain(SECRET);
    expect(s.secretSaved).toBe(true);
  });

  it("ignores malformed stored verification values instead of trusting them", async () => {
    store({ ...full, "auth.google.verified_at": 12345, "auth.google.verified_fingerprint": "nothex", "auth.google.verified_by": "x" });
    expect((await cfg.getGoogleProviderState(NOW)).state).toBe("configured");
  });
});

describe("saveGoogleProviderConfig", () => {
  const save = (over: Partial<Parameters<typeof cfg.saveGoogleProviderConfig>[0]> = {}) => cfg.saveGoogleProviderConfig({ actorId: 3, confirmed: true, ...over });
  const upserts = () => db.calls.filter((c) => c.key === "setting.upsert").map((c) => c.args[0] as { where: { key: string }; create: { value: string } });
  const events = () => db.calls.filter((c) => c.key === "auditLog.create").map((c) => (c.args[0] as { data: Record<string, string | null> }).data);
  beforeEach(() => store({}));

  it.each([
    ["a client ID that is not a Google one", { clientId: "my-client-id" }, "clientId"],
    ["a client ID with markup", { clientId: "<script>.apps.googleusercontent.com" }, "clientId"],
    ["a short secret", { clientSecret: "short" }, "clientSecret"],
    ["a secret with spaces", { clientSecret: "has some spaces in the secret" }, "clientSecret"],
    ["domains with a wildcard", { allowedDomains: ["*.example.com"] }, "allowedDomains"],
    ["domains that are addresses", { allowedDomains: ["a@example.com"] }, "allowedDomains"],
    ["domains that are not a list", { allowedDomains: "example.com" }, "allowedDomains"],
  ])("rejects %s, writing nothing", async (_n, input, field) => {
    const res = await save(input as never);
    expect(res).toMatchObject({ ok: false, status: 422 });
    expect(Object.keys((res as { errors: object }).errors)).toEqual([field]);
    expect(db.callKeys()).not.toContain("$transaction");
  });

  it("needs confirmation for a change, and writes nothing without it", async () => {
    expect(await save({ clientId: ID, confirmed: false })).toMatchObject({ ok: false, status: 403 });
    expect(db.callKeys()).not.toContain("$transaction");
  });

  it("an unchanged save is a no-op (no confirmation needed, nothing written, nothing audited)", async () => {
    store(full);
    expect(await save({ clientId: ID, allowedDomains: ["example.com"], confirmed: false })).toEqual({ ok: true, changed: [], verificationReset: false });
    expect(db.callKeys()).not.toContain("$transaction");
  });

  it("saves the client ID and domains, and stores the secret only encrypted", async () => {
    const res = await save({ clientId: ID, clientSecret: SECRET, allowedDomains: ["Example.com", "example.org"] });
    expect(res).toEqual({ ok: true, changed: ["clientId", "clientSecret", "allowedDomains"], verificationReset: false });
    const byKey = Object.fromEntries(upserts().map((u) => [u.where.key, JSON.parse(u.create.value)]));
    expect(byKey["auth.google.client_id"]).toBe(ID);
    expect(byKey["auth.allowed_domains"]).toEqual(["example.com", "example.org"]);
    expect(byKey["auth.google.client_secret"]).toMatch(/^enc:v1:/);
    expect(JSON.stringify(db.calls)).not.toContain(SECRET); // the plaintext reached nothing: not a query, not an audit row
  });

  it("refuses to save a secret when encryption is not configured, rather than store it in the clear", async () => {
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    expect(await save({ clientSecret: SECRET })).toMatchObject({ ok: false, status: 503 });
    expect(db.callKeys()).not.toContain("$transaction");
  });

  it("omitting the secret keeps the saved one", async () => {
    store(full);
    await save({ allowedDomains: ["example.org"] });
    expect(upserts().map((u) => u.where.key)).toEqual(["auth.allowed_domains"]);
  });

  it("audits the change with the client ID and domains, and only the FACT that the secret changed", async () => {
    store({ "auth.google.client_id": ID, "auth.allowed_domains": ["example.com"] });
    await save({ clientSecret: SECRET, allowedDomains: ["example.org"] });
    const [e] = events();
    expect(e).toMatchObject({ action: "auth.provider_configured", category: "security", userId: 3, resourceType: "auth_provider", resourceId: "google" });
    expect(JSON.parse(e.details as string)).toEqual({ changed: ["clientSecret", "allowedDomains"], client_secret_changed: true });
    expect(JSON.parse(e.beforeState as string)).toEqual({ allowed_domains: ["example.com"] });
    expect(JSON.parse(e.afterState as string)).toEqual({ allowed_domains: ["example.org"] });
    expect(JSON.stringify(events())).not.toContain(SECRET);
  });
});

describe("a change to the provider's configuration clears the verification, in the same transaction", () => {
  const verified = { ...full, "auth.google.verified_at": day(-1), "auth.google.verified_fingerprint": cfg.providerFingerprint(provider()), "auth.google.verified_by": 3, "auth.google.last_test_failed_at": day(-9), "auth.google.last_test_failure": "id_token_invalid" };
  const save = (over: Parameters<typeof cfg.saveGoogleProviderConfig>[0] extends infer T ? Partial<T> : never) => cfg.saveGoogleProviderConfig({ actorId: 3, confirmed: true, ...over } as never);
  const cleared = () => db.calls.filter((c) => c.key === "setting.deleteMany").flatMap((c) => (c.args[0] as { where: { key: { in: string[] } } }).where.key.in);

  it.each([
    ["the client ID", { clientId: "9999-other.apps.googleusercontent.com" }],
    ["the client secret", { clientSecret: "GOCSPX-a-different-secret-0123456789" }],
    ["the allowed domains", { allowedDomains: ["example.org"] }],
  ])("changing %s resets it, records that it did, and shows as not verified", async (_n, change) => {
    store(verified);
    const res = await save(change as never);
    expect(res).toMatchObject({ ok: true, verificationReset: true });
    expect(cleared().sort()).toEqual(["auth.google.last_test_failed_at", "auth.google.last_test_failure", "auth.google.verified_at", "auth.google.verified_by", "auth.google.verified_fingerprint"]);
    expect(db.callKeys().indexOf("$transaction")).toBeLessThan(db.callKeys().indexOf("setting.deleteMany")); // inside the transaction
    const actions = db.calls.filter((c) => c.key === "auditLog.create").map((c) => (c.args[0] as { data: { action: string } }).data.action);
    expect(actions).toEqual(["auth.provider_configured", "auth.provider_verification_reset"]);
  });

  it("a change that touches nothing relevant (the same values) resets nothing", async () => {
    store(verified);
    expect(await save({ clientId: ID, allowedDomains: ["example.com"], confirmed: false })).toMatchObject({ ok: true, changed: [], verificationReset: false });
    expect(cleared()).toEqual([]);
  });

  it("nothing to reset when there was no verification state", async () => {
    store(full);
    expect(await save({ allowedDomains: ["example.org"] })).toMatchObject({ ok: true, verificationReset: false });
    expect(cleared()).toEqual([]);
  });
});
