import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testCfg, testUser } from "@/lib/performance/test-fixtures";

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentUser: () => currentUser() }));
vi.mock("@/lib/performance/config", () => ({ getPerfConfig: async () => testCfg({ bugIssueTypeNames: ["Bug"], defectIssueTypeNames: ["Defect"] }) }));
const editIssue = vi.fn();
const loadEditSnapshot = vi.fn();
const loadEditOptions = vi.fn();
vi.mock("@/lib/performance/rowAdmin", () => ({
  editIssue: (...a: unknown[]) => editIssue(...a),
  loadEditSnapshot: (...a: unknown[]) => loadEditSnapshot(...a),
  loadEditOptions: (...a: unknown[]) => loadEditOptions(...a),
}));

const { GET, PATCH } = await import("./route");
const ctx = (key: string) => ({ params: Promise.resolve({ key }) });
const get = (key: string) => GET(new NextRequest(`http://localhost/api/qa/tracker/${key}/edit`), ctx(key));
const patch = (key: string, body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) =>
  PATCH(new NextRequest(`http://localhost/api/qa/tracker/${key}/edit`, { method: "PATCH", headers, body: typeof body === "string" ? body : JSON.stringify(body) }), ctx(key));
const GOOD = { version: "2026-11-09T00:00:00.000Z", changes: { summary: "New" }, confirm: true };

beforeEach(() => {
  currentUser.mockReset().mockResolvedValue(testUser({ id: 7, role: "admin" }));
  editIssue.mockReset().mockResolvedValue({ ok: true, changed: ["summary"], version: "2026-11-10T00:00:00.000Z" });
  loadEditSnapshot.mockReset().mockResolvedValue({ key: "CHK-1", version: "v", state: "active", values: { summary: "S" } });
  loadEditOptions.mockReset().mockResolvedValue({ statuses: [], issueTypes: [], severities: [], services: [], people: [] });
});

describe("edit endpoint: who may call it", () => {
  it("anonymous: 403 on both verbs", async () => {
    currentUser.mockResolvedValue(null);
    expect((await get("CHK-1")).status).toBe(403);
    expect((await patch("CHK-1", GOOD)).status).toBe(403);
  });

  for (const role of ["manager", "supervisor", "user", "some-custom-role"]) {
    it(`${role} (even with manage_settings/manage_users): 403 on both verbs, nothing loaded or edited`, async () => {
      currentUser.mockResolvedValue(testUser({ role, extraPermissions: JSON.stringify(["access_performance", "manage_settings", "manage_users", "manage_roles"]) }));
      expect((await get("CHK-1")).status).toBe(403);
      expect((await patch("CHK-1", GOOD)).status).toBe(403);
      expect(loadEditSnapshot).not.toHaveBeenCalled();
      expect(loadEditOptions).not.toHaveBeenCalled();
      expect(editIssue).not.toHaveBeenCalled();
    });
  }
});

describe("edit endpoint: GET", () => {
  it("returns the row's values, version and the dropdown choices, uncached", async () => {
    const res = await get("chk-1");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await res.json()).toMatchObject({ success: true, key: "CHK-1", version: "v", options: { people: [] } });
    expect(loadEditSnapshot).toHaveBeenCalledWith("CHK-1", { allowedTypes: ["Bug", "Defect"] });
  });
  it("400 for a malformed key, 404 when the issue is not an editable tracker row", async () => {
    expect((await get("x;drop")).status).toBe(400);
    loadEditSnapshot.mockResolvedValue(null);
    expect((await get("CHK-9")).status).toBe(404);
  });
});

describe("edit endpoint: PATCH", () => {
  it("passes the acting administrator, the changes, the version and the tracker scope", async () => {
    const res = await patch("chk-1", GOOD);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, key: "CHK-1", changed: ["summary"], version: "2026-11-10T00:00:00.000Z" });
    expect(editIssue).toHaveBeenCalledWith("CHK-1", { id: 7 }, { summary: "New" }, "2026-11-09T00:00:00.000Z", { allowedTypes: ["Bug", "Defect"] });
  });

  it("refuses a cross-site request, a non-JSON body, bad JSON, a missing confirm or a missing version", async () => {
    expect((await patch("CHK-1", GOOD, { "content-type": "application/json", "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await patch("CHK-1", "summary=x", { "content-type": "application/x-www-form-urlencoded" })).status).toBe(415);
    expect((await patch("CHK-1", "{nope")).status).toBe(400);
    expect((await patch("CHK-1", { ...GOOD, confirm: undefined })).status).toBe(422);
    expect((await patch("CHK-1", { changes: {}, confirm: true })).status).toBe(422);
    expect((await patch("x;drop", GOOD)).status).toBe(400);
    expect(editIssue).not.toHaveBeenCalled();
  });

  it("maps validation failures (with per-field messages), conflicts and not-found", async () => {
    editIssue.mockResolvedValueOnce({ ok: false, status: 422, code: "invalid", message: "Some fields are not valid.", fields: { parentKey: "an issue key" } });
    const bad = await patch("CHK-1", GOOD);
    expect(bad.status).toBe(422);
    expect(await bad.json()).toMatchObject({ code: "invalid", fields: { parentKey: "an issue key" } });
    editIssue.mockResolvedValueOnce({ ok: false, status: 409, code: "state_changed", message: "This issue changed since you opened it." });
    expect((await patch("CHK-1", GOOD)).status).toBe(409);
    editIssue.mockResolvedValueOnce({ ok: false, status: 404, code: "not_found", message: "Issue not found." });
    expect((await patch("CHK-9", GOOD)).status).toBe(404);
  });

  it("an unexpected failure is a 500 that says nothing was changed", async () => {
    editIssue.mockRejectedValueOnce(new Error("db down"));
    const res = await patch("CHK-1", GOOD);
    expect(res.status).toBe(500);
    expect((await res.json()).message).toMatch(/nothing was changed/);
  });
});
