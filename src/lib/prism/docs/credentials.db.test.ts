import { afterAll, beforeEach, describe, expect, it } from "vitest";

// Real PostgreSQL, throwaway database only. The round trip the admin relies on: save in Settings (encrypted), read back for Docs, status says so.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the GitHub Docs credential tests against host '${host}'.`);
process.env.SETTINGS_ENCRYPTION_KEY = "docs-cred-db-test-key-0123456789";

const { prisma } = await import("@/lib/db");
const { setSetting, invalidateSettingsSnapshot } = await import("@/lib/settings");
const { loadDocsAuthConfig, DOCS_CLIENT_ID_KEY, DOCS_CLIENT_SECRET_KEY } = await import("./credentials");
const { docsSetupStatus } = await import("./status");
const { isEncrypted } = await import("@/lib/secretBox");

const KEYS = [DOCS_CLIENT_ID_KEY, DOCS_CLIENT_SECRET_KEY];
beforeEach(async () => {
  process.env.SETTINGS_ENCRYPTION_KEY = "docs-cred-db-test-key-0123456789";
  await prisma.setting.deleteMany({ where: { key: { in: KEYS } } });
  invalidateSettingsSnapshot();
});
afterAll(async () => {
  await prisma.setting.deleteMany({ where: { key: { in: KEYS } } });
  await prisma.$disconnect();
});

describe("saved GitHub Docs credentials, against the real settings table", () => {
  it("the secret is encrypted in the column, readable by Docs, and the client ID is plain", async () => {
    await setSetting(DOCS_CLIENT_ID_KEY, "Iv1.abcdef123456");
    await setSetting(DOCS_CLIENT_SECRET_KEY, "the-real-client-secret");
    const row = await prisma.setting.findUniqueOrThrow({ where: { key: DOCS_CLIENT_SECRET_KEY } });
    expect(isEncrypted(JSON.parse(row.value))).toBe(true);
    expect(row.value).not.toContain("the-real-client-secret");
    expect(await loadDocsAuthConfig()).toEqual({ ok: true, config: { clientId: "Iv1.abcdef123456", clientSecret: "the-real-client-secret" } });
  });
  it("a save takes effect immediately (no stale snapshot), and rotating the encryption key makes the secret 'unreadable', not wrong", async () => {
    await setSetting(DOCS_CLIENT_ID_KEY, "Iv1.abcdef123456");
    expect(await loadDocsAuthConfig()).toEqual({ ok: false, problem: "client_secret_missing" });
    await setSetting(DOCS_CLIENT_SECRET_KEY, "the-real-client-secret");
    expect((await loadDocsAuthConfig()).ok).toBe(true);
    process.env.SETTINGS_ENCRYPTION_KEY = "a-rotated-encryption-key-9876543210";
    expect(await loadDocsAuthConfig()).toEqual({ ok: false, problem: "client_secret_unreadable" });
    const s = await docsSetupStatus(null, { APP_PUBLIC_URL: "https://performance.example" } as unknown as NodeJS.ProcessEnv);
    expect(s.clientSecret).toBe("unreadable");
    expect(s.issues.map((i) => i.code)).toContain("client_secret_unreadable");
    expect(JSON.stringify(s)).not.toMatch(/the-real-client-secret|enc:v1/);
  });
});
