import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";
import { isEncrypted } from "@/lib/secretBox";

process.env.SETTINGS_ENCRYPTION_KEY = "a-test-passphrase-long-enough";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const { SECRET_SETTING_KEYS, getSetting, invalidateSettingsSnapshot, setSetting } =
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
    await setSetting("prism.docs.client_secret", "super-secret-token");
    const call = db.calls.find((c) => c.key === "setting.upsert");
    const stored = (call?.args[0] as { create: { value: string } }).create.value;

    expect(stored).not.toContain("super-secret-token");
    expect(isEncrypted(JSON.parse(stored))).toBe(true);
  });

  it("hands consumers back the plaintext token", async () => {
    await setSetting("prism.docs.client_secret", "super-secret-token");
    const stored = (db.calls.find((c) => c.key === "setting.upsert")?.args[0] as {
      create: { value: string };
    }).create.value;

    invalidateSettingsSnapshot();
    db.on("setting.findMany", [{ key: "prism.docs.client_secret", value: stored }]);
    expect(await getSetting<string>("prism.docs.client_secret")).toBe("super-secret-token");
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
    await setSetting("prism.docs.client_id", "client-id-123");
    const stored = (db.calls.find((c) => c.key === "setting.upsert")?.args[0] as {
      create: { value: string };
    }).create.value;
    expect(JSON.parse(stored)).toBe("client-id-123");
  });

  it("treats the GitHub Docs OAuth client secret as a secret", () => {
    expect(SECRET_SETTING_KEYS).toContain("prism.docs.client_secret");
  });

  it("does not encrypt an empty token — empty means 'not configured'", async () => {
    await setSetting("prism.docs.client_secret", "");
    const stored = (db.calls.find((c) => c.key === "setting.upsert")?.args[0] as {
      create: { value: string };
    }).create.value;
    expect(JSON.parse(stored)).toBe("");
  });
});

describe("compatibility with pre-encryption rows", () => {
  // The lazy migration: installs that have not run the backfill keep working.
  it("reads a legacy plaintext token unchanged", async () => {
    db.on("setting.findMany", [row("prism.docs.client_secret", "legacy-plaintext")]);
    expect(await getSetting<string>("prism.docs.client_secret")).toBe("legacy-plaintext");
  });

  // A wrong or rotated key must read as "not configured" (a disabled
  // integration) rather than handing a corrupt string on as a credential.
  it("degrades an undecryptable token to empty rather than throwing", async () => {
    // warn, not error: this is a handled, recovered-from condition (the
    // operator just re-enters the token), not an app failure.
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    db.on("setting.findMany", [row("prism.docs.client_secret", "enc:v1:bad:bad:bad")]);
    expect(await getSetting<string>("prism.docs.client_secret")).toBe("");
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("keeps other settings readable when one secret fails to decrypt", async () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    db.on("setting.findMany", [
      row("prism.docs.client_secret", "enc:v1:bad:bad:bad"),
      row("prism.docs.client_id", "client-id-123"),
    ]);
    expect(await getSetting<string>("prism.docs.client_id")).toBe("client-id-123");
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
