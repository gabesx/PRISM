import { beforeEach, describe, expect, it, vi } from "vitest";
import { testUser } from "@/lib/performance/test-fixtures";

const SECRET_TOKEN = "super-secret-token-value";
const WEBHOOK = "https://chat.googleapis.com/v1/spaces/AAA/messages?key=k&token=t";

// The real registry (SETTING_DEFAULTS, SECRET_SETTING_KEYS) with only the database read replaced:
// what a caller may read must be checked against the keys that really exist.
let stored: Record<string, unknown>;
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/settings")>()),
  bumpCacheVersion: async () => 1,
  getSetting: async () => undefined,
  setSetting: async () => undefined,
  getAllSettings: async () => stored,
}));

let actor = testUser({ role: "manager" });
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  requirePermission: async (permission: string) => {
    const { hasPermission } = await importOriginal<typeof import("@/lib/auth")>();
    return hasPermission(actor, permission) ? actor : null;
  },
}));

const { GET, PERFORMANCE_USER_SETTING_KEYS, readableSettingKeys } = await import("./route");
const { SETTING_DEFAULTS, SECRET_SETTING_KEYS } = await import("@/lib/settings");

beforeEach(() => {
  actor = testUser({ role: "manager" });
  stored = {
    ...SETTING_DEFAULTS,
    "jira.url": "https://x.atlassian.net",
    "jira.username": "bot@example.com",
    "jira.api_token": SECRET_TOKEN,
    "github.api_token": SECRET_TOKEN,
    "github.oauth_access_token": SECRET_TOKEN,
    "performance.digest.webhook_url": WEBHOOK,
    "performance.qa_ritual.hidden_projects": ["OPUS"],
    // not in the registry: internal state, and per-person Workload Analysis data
    "performance.cache_version": 9,
    "performance.last_sync_at": "2026-10-25T00:00:00Z",
    "workload_analysis.template": { sections: [] },
    "workload_analysis.person.7": { departemen: "private", remark: "private note" },
    "workload_analysis.project.7.2026": { "E-1": { hour: 8, remark: "private" } },
    "workload_analysis.sections.7": { daily: [{ text: "private", hour: 1, remark: "" }] },
    "something.unknown": "surprise",
  };
});

const get = async () => (await GET()).json();

describe("GET /api/settings/config", () => {
  it("403s without access_performance", async () => {
    actor = testUser({ role: "user" });
    expect((await GET()).status).toBe(403);
  });

  it("gives a performance user only the keys a page they can open reads", async () => {
    const body = await get();
    expect(Object.keys(body.settings)).toEqual(["performance.qa_ritual.hidden_projects"]);
    expect(body.settings["performance.qa_ritual.hidden_projects"]).toEqual(["OPUS"]);
    expect(body.secrets_saved).toEqual({});
    expect(body.secrets_hints).toEqual({});
    const text = JSON.stringify(body);
    for (const leaked of ["bot@example.com", "atlassian.net", SECRET_TOKEN, "chat.googleapis.com"]) expect(text).not.toContain(leaked);
  });

  it("pins the performance-user allow-list, so widening it is a reviewed change", () => {
    expect([...PERFORMANCE_USER_SETTING_KEYS]).toEqual(["performance.qa_ritual.hidden_projects"]);
  });

  it("gives an admin the registered settings, with secrets omitted entirely", async () => {
    actor = testUser({ role: "admin" });
    const body = await get();
    expect(body.settings["jira.url"]).toBe("https://x.atlassian.net");
    for (const key of SECRET_SETTING_KEYS) expect(body.settings, key).not.toHaveProperty(key);
    expect(body.secrets_saved).toEqual({
      "jira.api_token": true,
      "github.api_token": true,
      "github.oauth_access_token": true,
      "prism.docs.client_secret": false, // not saved in this fixture
      "performance.digest.webhook_url": true,
    });
    const text = JSON.stringify(body);
    expect(text).not.toContain(SECRET_TOKEN);
    expect(text).not.toContain(WEBHOOK);
  });

  it("never returns private per-person, internal or unknown keys, to anyone", async () => {
    for (const role of ["manager", "admin"]) {
      actor = testUser({ role });
      const keys = Object.keys((await get()).settings);
      expect(keys.filter((k) => k.startsWith("workload_analysis.")), role).toEqual([]);
      for (const hidden of ["performance.cache_version", "performance.last_sync_at", "something.unknown"]) {
        expect(keys, `${role}: ${hidden}`).not.toContain(hidden);
      }
    }
  });

  it("only ever returns keys from the allow-list for that caller", async () => {
    for (const [role, isAdmin] of [["manager", false], ["admin", true]] as const) {
      actor = testUser({ role });
      const allowed = new Set(readableSettingKeys(isAdmin));
      for (const key of Object.keys((await get()).settings)) expect(allowed.has(key), `${role}: ${key}`).toBe(true);
    }
  });

  // Canary: a future secret added to SETTING_DEFAULTS but forgotten in SECRET_SETTING_KEYS would
  // become admin-readable. Name-based, so it is a tripwire for review, not a proof.
  it("no admin-readable registered key looks like a credential", () => {
    const suspicious = readableSettingKeys(true).filter((k) => /token|secret|password|webhook|api_key|private/i.test(k));
    expect(suspicious).toEqual([]);
  });
});
