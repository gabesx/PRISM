import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testCfg, testUser } from "@/lib/performance/test-fixtures";

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentUser: () => currentUser() }));
vi.mock("@/lib/performance/config", () => ({ getPerfConfig: async () => testCfg({ bugIssueTypeNames: ["Bug"], defectIssueTypeNames: ["Defect"] }) }));
const probe = { search: vi.fn(), getIssue: vi.fn(), canBrowse: vi.fn() };
vi.mock("@/lib/performance/deletionProbe", () => ({ adminActionProbe: async () => probe }));
const markIssueDeleted = vi.fn();
const restoreIssue = vi.fn();
vi.mock("@/lib/performance/deletionAdmin", () => ({ markIssueDeleted: (...a: unknown[]) => markIssueDeleted(...a), restoreIssue: (...a: unknown[]) => restoreIssue(...a) }));

const { POST } = await import("./route");

const req = (key: string, body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) =>
  POST(new NextRequest(`http://localhost/api/qa/tracker/${key}/deletion`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }), { params: Promise.resolve({ key }) });
const GOOD = { action: "mark_deleted", confirm: true };

beforeEach(() => {
  currentUser.mockReset().mockResolvedValue(testUser({ id: 7, role: "admin" }));
  markIssueDeleted.mockReset().mockResolvedValue({ ok: true, state: "deleted", jiraCheck: "confirmed_missing", at: "2026-11-10T00:00:00.000Z" });
  restoreIssue.mockReset().mockResolvedValue({ ok: true, state: "active", at: "2026-11-10T00:00:00.000Z" });
});

describe("POST /api/qa/tracker/[key]/deletion: who may call it", () => {
  it("rejects anonymous callers", async () => {
    currentUser.mockResolvedValue(null);
    expect((await req("CHK-1", GOOD)).status).toBe(403);
  });

  for (const role of ["manager", "supervisor", "user", "some-custom-role"]) {
    it(`rejects ${role}, even holding access_performance, for BOTH actions, before touching anything`, async () => {
      currentUser.mockResolvedValue(testUser({ role, extraPermissions: JSON.stringify(["access_performance", "manage_settings", "manage_users"]) }));
      expect((await req("CHK-1", GOOD)).status).toBe(403);
      expect((await req("CHK-1", { action: "restore", confirm: true })).status).toBe(403);
      expect(markIssueDeleted).not.toHaveBeenCalled();
      expect(restoreIssue).not.toHaveBeenCalled();
    });
  }
});

describe("POST /api/qa/tracker/[key]/deletion: request validation (administrator)", () => {
  it("refuses a cross-site request and a non-JSON body", async () => {
    expect((await req("CHK-1", GOOD, { "content-type": "application/json", "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await req("CHK-1", "action=mark_deleted&confirm=true", { "content-type": "application/x-www-form-urlencoded" })).status).toBe(415);
    expect(markIssueDeleted).not.toHaveBeenCalled();
  });

  it("requires a real issue key, valid JSON, a known action, and confirm: true", async () => {
    expect((await req("x;drop", GOOD)).status).toBe(400);
    expect((await req("CHK-1", "{not json")).status).toBe(400);
    expect((await req("CHK-1", { action: "delete_everything", confirm: true })).status).toBe(422);
    expect((await req("CHK-1", { action: "mark_deleted" })).status).toBe(422);
    expect((await req("CHK-1", { action: "mark_deleted", confirm: "yes" })).status).toBe(422);
    expect(markIssueDeleted).not.toHaveBeenCalled();
  });
});

describe("POST /api/qa/tracker/[key]/deletion: actions (administrator)", () => {
  it("marks deleted: passes the acting administrator, the Jira probe and the tracker's issue types", async () => {
    const res = await req("chk-1", GOOD);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, key: "CHK-1", state: "deleted", jiraCheck: "confirmed_missing" });
    expect(markIssueDeleted).toHaveBeenCalledWith("CHK-1", { id: 7 }, probe, ["Bug", "Defect"], expect.any(Date), { force: false });
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("force: the administrator's Delete on any active row passes force through; force is rejected anywhere else", async () => {
    expect((await req("CHK-1", { action: "mark_deleted", confirm: true, force: true })).status).toBe(200);
    expect(markIssueDeleted).toHaveBeenCalledWith("CHK-1", { id: 7 }, probe, ["Bug", "Defect"], expect.any(Date), { force: true });
    expect((await req("CHK-1", { action: "restore", confirm: true, force: true })).status).toBe(422);
    expect((await req("CHK-1", { action: "mark_deleted", confirm: true, force: "yes" })).status).toBe(422);
    expect(markIssueDeleted).toHaveBeenCalledTimes(1);
  });

  it("restores", async () => {
    const res = await req("CHK-1", { action: "restore", confirm: true });
    expect(await res.json()).toMatchObject({ success: true, state: "active" });
    expect(restoreIssue).toHaveBeenCalledWith("CHK-1", { id: 7 }, ["Bug", "Defect"]);
  });

  it("maps refusals to their status, and tells the UI when Jira still has the issue", async () => {
    markIssueDeleted.mockResolvedValueOnce({ ok: false, status: 409, code: "jira_has_issue", message: "Jira still has this issue", cleared: true });
    const res = await req("CHK-1", GOOD);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ success: false, code: "jira_has_issue", cleared: true });
    markIssueDeleted.mockResolvedValueOnce({ ok: false, status: 404, code: "not_found", message: "Issue not found." });
    expect((await req("CHK-9", GOOD)).status).toBe(404);
  });

  it("a failure inside the action is a 500 that says nothing was changed", async () => {
    markIssueDeleted.mockRejectedValueOnce(new Error("db down"));
    const res = await req("CHK-1", GOOD);
    expect(res.status).toBe(500);
    expect((await res.json()).message).toMatch(/nothing was changed/);
  });
});
