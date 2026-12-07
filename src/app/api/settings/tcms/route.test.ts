import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createPrismaMock } from "@/test/harness";
import { testUser } from "@/lib/performance/test-fixtures";

const TOKEN = `tcms_${"ab12".repeat(12)}`; // tcms_ + 48 hex
const TOKEN2 = `tcms_${"cd34".repeat(12)}`;

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

// An in-memory settings table: setSetting stores what it is given, so a test can see exactly what would land in the database.
const store = new Map<string, unknown>();
vi.mock("@/lib/settings", () => ({
  getSetting: async (k: string) => store.get(k),
  setSetting: async (k: string, v: unknown) => void store.set(k, v),
}));

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const { GET, PUT } = await import("./route");
const admin = testUser({ id: 9, role: "admin" });
const plain = testUser({ id: 5, role: "user" });

const put = (body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) =>
  PUT(new NextRequest("http://localhost/api/settings/tcms", { method: "PUT", headers, body: typeof body === "string" ? body : JSON.stringify(body) }));
const get = () => GET(new NextRequest("http://localhost/api/settings/tcms"));

let audits: Array<{ data: { userId: number; action: string; details: string } }>;

beforeEach(() => {
  db.reset();
  store.clear();
  audits = [];
  currentUser.mockResolvedValue(admin);
  process.env.SETTINGS_ENCRYPTION_KEY = "test-encryption-key-123456";
  delete process.env.TCMS_KEY;
  delete process.env.TCMS_API_BASE_URL;
  delete process.env.TCMS_API_TIMEOUT_MS;
  db.on("auditLog.create", (a: (typeof audits)[number]) => (audits.push(a), {}));
});

describe("GET /api/settings/tcms", () => {
  it("refuses anyone but an administrator", async () => {
    currentUser.mockResolvedValue(plain);
    expect((await get()).status).toBe(403);
    currentUser.mockResolvedValue(null);
    expect((await get()).status).toBe(403);
  });

  it("reports a fresh install as not configured, without a token", async () => {
    const body = await (await get()).json();
    expect(body).toMatchObject({ success: true, tokenSaved: false, tokenHint: "", state: "disabled", encryptionConfigured: true });
  });

  it("never returns the token, only that one is saved and its last four characters", async () => {
    store.set("tcms.api_token", TOKEN);
    store.set("tcms.api_base_url", "https://te-portal.allofresh.com/tcms");
    const res = await get();
    const text = await res.text();
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("tcms_");
    const body = JSON.parse(text);
    expect(body).toMatchObject({ tokenSaved: true, tokenHint: TOKEN.slice(-4), state: "ready", baseUrl: "https://te-portal.allofresh.com/tcms" });
    expect(res.headers.get("cache-control")).toContain("no-store");
  });
});

describe("PUT /api/settings/tcms", () => {
  it("refuses a non-admin, a cross-site call and a non-JSON body, and writes nothing", async () => {
    currentUser.mockResolvedValue(plain);
    expect((await put({ token: TOKEN })).status).toBe(403);
    currentUser.mockResolvedValue(admin);
    expect((await put({ token: TOKEN }, { "content-type": "application/json", "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await put("token=x", { "content-type": "text/plain" })).status).toBe(415);
    expect(store.size).toBe(0);
    expect(audits).toEqual([]);
  });

  it("saves the address, timeout and token, and audits the field names only", async () => {
    const res = await put({ baseUrl: "https://te-portal.allofresh.com/tcms/", timeoutMs: 20000, token: TOKEN });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(TOKEN);
    expect(store.get("tcms.api_base_url")).toBe("https://te-portal.allofresh.com/tcms"); // normalised: no trailing slash
    expect(store.get("tcms.api_timeout_ms")).toBe(20000);
    expect(store.get("tcms.api_token")).toBe(TOKEN); // setSetting encrypts it for the table (SECRET_SETTING_KEYS)
    expect(JSON.parse(text)).toMatchObject({ state: "ready", tokenSaved: true });
    expect(audits).toHaveLength(1);
    expect(audits[0].data).toMatchObject({ userId: 9, action: "settings.tcms.updated" });
    expect(audits[0].data.details).not.toContain(TOKEN);
    expect(JSON.parse(audits[0].data.details).fields.sort()).toEqual(["baseUrl", "timeoutMs", "token"]);
  });

  it("keeps the saved token when the token field is empty or missing", async () => {
    store.set("tcms.api_token", TOKEN);
    await put({ baseUrl: "https://te-portal.allofresh.com/tcms", token: "" });
    await put({ timeoutMs: 15000 });
    expect(store.get("tcms.api_token")).toBe(TOKEN);
  });

  it("replaces the token with a new one and removes it on request", async () => {
    store.set("tcms.api_token", TOKEN);
    await put({ token: TOKEN2 });
    expect(store.get("tcms.api_token")).toBe(TOKEN2);
    const res = await put({ clearToken: true });
    expect(store.get("tcms.api_token")).toBe("");
    expect(await res.json()).toMatchObject({ tokenSaved: false });
    expect(JSON.parse(audits.at(-1)!.data.details).fields).toEqual(["token"]);
  });

  it("does not write or audit when nothing changed", async () => {
    store.set("tcms.api_token", TOKEN);
    const res = await put({ token: TOKEN });
    expect((await res.json()).changed).toEqual([]);
    expect(audits).toEqual([]);
  });

  it.each([
    ["a token that is not a TCMS token", { token: "hunter2" }, "token"],
    ["an http address", { baseUrl: "http://te-portal.allofresh.com/tcms" }, "baseUrl"],
    ["an IP address", { baseUrl: "https://10.0.0.5/tcms" }, "baseUrl"],
    ["credentials in the address", { baseUrl: "https://a:b@te-portal.allofresh.com/tcms" }, "baseUrl"],
    ["a path trick", { baseUrl: "https://te-portal.allofresh.com/%2e%2e/admin" }, "baseUrl"],
    ["a timeout out of range", { timeoutMs: 10 }, "timeoutMs"],
    ["a timeout that is not a number", { timeoutMs: "soon" }, "timeoutMs"],
    ["a token that is not text", { token: 123 }, "token"],
  ])("rejects %s with 422 and saves nothing, even next to valid fields", async (_n, patch, field) => {
    const res = await put({ baseUrl: "https://te-portal.allofresh.com/tcms", ...patch });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(Object.keys(body.errors)).toContain(field);
    expect(JSON.stringify(body)).not.toContain("hunter2");
    expect(store.size).toBe(0);
    expect(audits).toEqual([]);
  });

  it("refuses to save a token when the encryption key is missing, rather than storing it in the clear", async () => {
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    const res = await put({ token: TOKEN });
    expect(res.status).toBe(503);
    expect(store.has("tcms.api_token")).toBe(false);
    expect((await (await get()).json()).encryptionConfigured).toBe(false);
  });

  it("clears the address or the timeout with an empty value, so the environment applies again", async () => {
    store.set("tcms.api_base_url", "https://te-portal.allofresh.com/tcms");
    store.set("tcms.api_timeout_ms", 20000);
    await put({ baseUrl: "", timeoutMs: "" });
    expect(store.get("tcms.api_base_url")).toBe("");
    expect(store.get("tcms.api_timeout_ms")).toBe("");
  });

  it("rejects a body that is not a JSON object", async () => {
    expect((await put("[1]")).status).toBe(400);
    expect((await put("{bad")).status).toBe(400);
  });
});

describe("settings take precedence over the environment, and the environment is the fallback", () => {
  it("a saved address and token win over TCMS_KEY / TCMS_API_BASE_URL, and a missing saved field falls back", async () => {
    const { resolveTcmsApiConfig } = await import("@/lib/integrations/tcms/settings");
    process.env.TCMS_KEY = TOKEN;
    process.env.TCMS_API_BASE_URL = "https://env.allofresh.com/tcms";
    let r = await resolveTcmsApiConfig();
    expect(r.state === "ready" && r.config.baseUrl).toBe("https://env.allofresh.com/tcms");
    store.set("tcms.api_base_url", "https://te-portal.allofresh.com/tcms");
    store.set("tcms.api_token", TOKEN2);
    r = await resolveTcmsApiConfig();
    expect(r.state === "ready" && r.config.baseUrl).toBe("https://te-portal.allofresh.com/tcms");
    expect(r.state === "ready" && r.config.token).toBe(TOKEN2);
    store.set("tcms.api_token", "");
    r = await resolveTcmsApiConfig();
    expect(r.state === "ready" && r.config.token).toBe(TOKEN); // empty saved token: the environment again
  });
});
