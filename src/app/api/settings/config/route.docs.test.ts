import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { testUser } from "@/lib/performance/test-fixtures";

// The GitHub Docs credentials go through the ORDINARY settings save path. This pins what the owner relies on: the secret is written through the
// encrypting setter, a blank field keeps the saved one, the response and the audit entry never contain the value, and the page never gets it back.
const SECRET = "docs-client-secret-value-1234567890";
const calls: { key: string; value: unknown }[] = [];
const audit: { data: { details: string; action: string } }[] = [];
let saved: Record<string, unknown> = {};
vi.mock("@/lib/db", () => ({ prisma: { auditLog: { create: async (a: { data: { details: string; action: string } }) => void audit.push(a) } } }));
vi.mock("@/lib/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/settings")>()),
  bumpCacheVersion: async () => 7,
  getSetting: async (k: string) => saved[k],
  setSetting: async (key: string, value: unknown) => void calls.push({ key, value }),
  getAllSettings: async () => ({ ...saved }),
}));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  requirePermission: async () => testUser({ role: "admin" }),
}));
process.env.SETTINGS_ENCRYPTION_KEY = "a-long-enough-encryption-key-0123";

const { POST, GET } = await import("./route");
const post = (settings: Record<string, unknown>) => POST(new NextRequest("http://localhost/api/settings/config", { method: "POST", body: JSON.stringify({ settings }), headers: { "content-type": "application/json" } }));

beforeEach(() => {
  calls.length = 0;
  audit.length = 0;
  saved = {};
});

describe("saving the GitHub Docs credentials from Settings > GitHub", () => {
  it("writes both keys through the settings setter (which encrypts the secret) and answers without the value", async () => {
    const res = await post({ "prism.docs.client_id": "Iv1.abcdef123456", "prism.docs.client_secret": SECRET });
    expect(res.status).toBe(200);
    expect(calls).toEqual([
      { key: "prism.docs.client_id", value: "Iv1.abcdef123456" },
      { key: "prism.docs.client_secret", value: SECRET },
    ]);
    expect(JSON.stringify(await res.json())).not.toContain(SECRET);
  });
  it("a blank secret keeps the saved one (nothing is written for it), while the client ID can still change", async () => {
    saved = { "prism.docs.client_secret": SECRET };
    const res = await post({ "prism.docs.client_id": "Iv1.new000000001", "prism.docs.client_secret": "" });
    expect(res.status).toBe(200);
    expect(calls).toEqual([{ key: "prism.docs.client_id", value: "Iv1.new000000001" }]);
  });
  it("the audit entry names the keys that changed and never a value", async () => {
    await post({ "prism.docs.client_id": "Iv1.abcdef123456", "prism.docs.client_secret": SECRET });
    expect(audit).toHaveLength(1);
    expect(audit[0].data.action).toBe("settings.updated");
    expect(audit[0].data.details).toContain("prism.docs.client_secret");
    expect(audit[0].data.details).not.toContain(SECRET);
    expect(audit[0].data.details).not.toContain("Iv1.abcdef123456");
  });
  it("is refused (503) rather than stored in the clear when the encryption key is missing", async () => {
    const key = process.env.SETTINGS_ENCRYPTION_KEY;
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    try {
      expect((await post({ "prism.docs.client_secret": SECRET })).status).toBe(503);
      expect(calls).toEqual([]);
    } finally {
      process.env.SETTINGS_ENCRYPTION_KEY = key;
    }
  });
  it("the page never gets the secret back: only whether one is saved (and the client ID, which is not a secret)", async () => {
    saved = { "prism.docs.client_id": "Iv1.abcdef123456", "prism.docs.client_secret": SECRET };
    const res = await GET();
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain(SECRET);
    expect(text).toContain('"prism.docs.client_secret":true');
  });
});
