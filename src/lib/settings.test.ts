import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";
import { isEncrypted } from "@/lib/secretBox";

process.env.SETTINGS_ENCRYPTION_KEY = "a-test-passphrase-long-enough";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const { SECRET_SETTING_KEYS, SETTING_DEFAULTS, getSetting, invalidateSettingsSnapshot, setSetting } =
  await import("@/lib/settings");

/** The `value` column as prisma would store it. */
const row = (key: string, value: unknown) => ({ key, value: JSON.stringify(value) });

beforeEach(() => {
  db.reset();
  invalidateSettingsSnapshot();
  db.on("setting.findMany", []);
  db.on("setting.upsert", {});
});

describe("secret settings are encrypted at rest", () => {
  it("stores ciphertext, not the token", async () => {
    await setSetting("jira.api_token", "super-secret-token");
    const call = db.calls.find((c) => c.key === "setting.upsert");
    const stored = (call?.args[0] as { create: { value: string } }).create.value;

    expect(stored).not.toContain("super-secret-token");
    expect(isEncrypted(JSON.parse(stored))).toBe(true);
  });

  it("hands consumers back the plaintext token", async () => {
    await setSetting("jira.api_token", "super-secret-token");
    const stored = (db.calls.find((c) => c.key === "setting.upsert")?.args[0] as {
      create: { value: string };
    }).create.value;

    invalidateSettingsSnapshot();
    db.on("setting.findMany", [{ key: "jira.api_token", value: stored }]);
    expect(await getSetting<string>("jira.api_token")).toBe("super-secret-token");
  });

  it("covers every declared secret key", async () => {
    for (const key of SECRET_SETTING_KEYS) {
      db.reset();
      db.on("setting.upsert", {});
      await setSetting(key, `token-for-${key}`);
      const stored = (db.calls.find((c) => c.key === "setting.upsert")?.args[0] as {
        create: { value: string };
      }).create.value;
      expect(isEncrypted(JSON.parse(stored))).toBe(true);
    }
  });

  it("leaves non-secret settings as plain JSON", async () => {
    await setSetting("jira.url", "https://example.atlassian.net");
    const stored = (db.calls.find((c) => c.key === "setting.upsert")?.args[0] as {
      create: { value: string };
    }).create.value;
    expect(JSON.parse(stored)).toBe("https://example.atlassian.net");
  });

  it("treats the Google Chat digest webhook as a secret", () => {
    expect(SECRET_SETTING_KEYS).toContain("performance.digest.webhook_url");
  });

  it("does not encrypt an empty token — empty means 'not configured'", async () => {
    await setSetting("jira.api_token", "");
    const stored = (db.calls.find((c) => c.key === "setting.upsert")?.args[0] as {
      create: { value: string };
    }).create.value;
    expect(JSON.parse(stored)).toBe("");
  });
});

describe("weekly digest settings defaults", () => {
  it("is off until an admin pastes a Google Chat webhook and enables it", () => {
    expect(SETTING_DEFAULTS["performance.digest.enabled"]).toBe(false);
    expect(SETTING_DEFAULTS["performance.digest.webhook_url"]).toBe("");
  });

  it("defaults to Monday 08:00 Asia/Jakarta (Hobby daily tick)", () => {
    expect(SETTING_DEFAULTS["performance.digest.weekday"]).toBe(1);
    expect(SETTING_DEFAULTS["performance.digest.hour"]).toBe(8);
  });
});

describe("compatibility with pre-encryption rows", () => {
  // The lazy migration: installs that have not run the backfill keep working.
  it("reads a legacy plaintext token unchanged", async () => {
    db.on("setting.findMany", [row("jira.api_token", "legacy-plaintext")]);
    expect(await getSetting<string>("jira.api_token")).toBe("legacy-plaintext");
  });

  // A wrong or rotated key must read as "not configured" (a disabled
  // integration) rather than handing a corrupt string to Jira as a credential.
  it("degrades an undecryptable token to empty rather than throwing", async () => {
    // warn, not error: this is a handled, recovered-from condition (the
    // operator just re-enters the token), not an app failure.
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    db.on("setting.findMany", [row("jira.api_token", "enc:v1:bad:bad:bad")]);
    expect(await getSetting<string>("jira.api_token")).toBe("");
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("keeps other settings readable when one secret fails to decrypt", async () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    db.on("setting.findMany", [
      row("jira.api_token", "enc:v1:bad:bad:bad"),
      row("jira.url", "https://example.atlassian.net"),
    ]);
    expect(await getSetting<string>("jira.url")).toBe("https://example.atlassian.net");
    spy.mockRestore();
  });
});

describe("the settings snapshot is shared by every loaded copy of the module", () => {
  it("a write through one copy is visible at once through another", async () => {
    vi.resetModules();
    const writer = await import("@/lib/settings");
    vi.resetModules();
    const reader = await import("@/lib/settings");
    expect(reader).not.toBe(writer);

    expect(await reader.getSetting("activity_log.enabled")).toBeUndefined();
    await writer.setSetting("activity_log.enabled", true);
    db.on("setting.findMany", [row("activity_log.enabled", true)]);

    expect(await reader.getSetting("activity_log.enabled")).toBe(true);
  });
});

describe("the TCMS API token", () => {
  const TOKEN = `tcms_${"ab12".repeat(12)}`;
  it("is a secret setting kept out of the generic settings API, and is stored as ciphertext", async () => {
    expect(SECRET_SETTING_KEYS).toContain("tcms.api_token");
    expect(Object.keys(SETTING_DEFAULTS)).not.toContain("tcms.api_token"); // so /api/settings/config can neither read nor write it
    await setSetting("tcms.api_token", TOKEN);
    const stored = (db.calls.find((c) => c.key === "setting.upsert")?.args[0] as { create: { value: string } }).create.value;
    expect(stored).not.toContain(TOKEN);
    expect(isEncrypted(JSON.parse(stored))).toBe(true);
    invalidateSettingsSnapshot();
    db.on("setting.findMany", [{ key: "tcms.api_token", value: stored }]);
    expect(await getSetting("tcms.api_token")).toBe(TOKEN);
  });
});
