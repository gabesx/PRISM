import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The performance backfill route: guards, the response contract the Team Dashboard button relies on, and the resume/refuse/failure paths.
const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
  hasPermission: (u: { perms?: string[] }) => !!u.perms?.includes("access_performance"),
}));
const run = vi.fn();
vi.mock("@/lib/backfill", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/backfill")>()), runBackfillFromHistory: (...a: unknown[]) => run(...a) }));
const { BackfillAlreadyRunningError, BackfillBatchError } = await import("@/lib/backfill");
const { POST } = await import("./route");

const post = (body?: unknown) => POST(new Request("http://x/api/performance/backfill", { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
const admin = { id: 7, role: "admin", perms: ["access_performance"] };
const saved = process.env.ALLOW_WEB_MIGRATE;
beforeEach(() => {
  process.env.ALLOW_WEB_MIGRATE = "true";
  currentUser.mockReset().mockResolvedValue(admin);
  run.mockReset().mockResolvedValue({ issuesProcessed: 10, issuesWritten: 3, usersUpserted: 2, completed: true, nextCursor: null, batches: 1, runId: "r1" });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  if (saved === undefined) delete process.env.ALLOW_WEB_MIGRATE;
  else process.env.ALLOW_WEB_MIGRATE = saved;
});

describe("POST /api/performance/backfill", () => {
  it("keeps its guards: signed out, no permission, not admin, and the ALLOW_WEB_MIGRATE switch", async () => {
    currentUser.mockResolvedValueOnce(null);
    expect((await post()).status).toBe(403);
    currentUser.mockResolvedValueOnce({ id: 1, role: "admin", perms: [] });
    expect((await post()).status).toBe(403);
    currentUser.mockResolvedValueOnce({ id: 1, role: "manager", perms: ["access_performance"] });
    expect((await post()).status).toBe(403);
    process.env.ALLOW_WEB_MIGRATE = "false";
    expect((await post()).status).toBe(403);
    expect(run).not.toHaveBeenCalled();
  });

  it("a finished run keeps the response shape the button and the docs already know", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ success: true, message: "Performance backfill completed (10 issues).", performance_backfill: { issuesProcessed: 10, issuesWritten: 3, usersUpserted: 2 } });
    expect(body).not.toHaveProperty("next_cursor");
    expect(run).toHaveBeenCalledWith(7, expect.objectContaining({ reset: false, resumeAfter: null, deadlineAt: expect.any(Number) }));
  });

  it("gives the run a deadline well inside maxDuration", async () => {
    await post();
    const { deadlineAt } = run.mock.calls[0][1] as { deadlineAt: number };
    expect(deadlineAt - Date.now()).toBeGreaterThan(200_000);
    expect(deadlineAt - Date.now()).toBeLessThanOrEqual(240_000);
  });

  it("passes reset and a resume cursor through, and ignores a cursor that is not a short string", async () => {
    await post({ reset: true, resume_after: "ABC-123" });
    expect(run).toHaveBeenLastCalledWith(7, expect.objectContaining({ reset: true, resumeAfter: "ABC-123" }));
    await post({ resume_after: 42 });
    expect(run).toHaveBeenLastCalledWith(7, expect.objectContaining({ resumeAfter: null }));
    await post({ resume_after: "x".repeat(201) });
    expect(run).toHaveBeenLastCalledWith(7, expect.objectContaining({ resumeAfter: null }));
  });

  it("an unfinished run is a 200 with next_cursor, so the caller continues instead of treating it as done", async () => {
    run.mockResolvedValueOnce({ issuesProcessed: 4000, issuesWritten: 4000, usersUpserted: 9, completed: false, nextCursor: "OPUS-4000", batches: 20 });
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, next_cursor: "OPUS-4000", message: expect.stringContaining("paused after 4000 issues") });
  });

  it("says so, in the message and the result, when issues were skipped as too large", async () => {
    run.mockResolvedValueOnce({ issuesProcessed: 99, issuesWritten: 5, usersUpserted: 1, completed: true, nextCursor: null, issuesOversized: 2, oversized: [{ issueKey: "A-1", bytes: 9_999_999 }, { issueKey: "A-2", bytes: 8_888_888 }] });
    const body = await (await post()).json();
    expect(body.message).toContain("Performance backfill completed (99 issues).");
    expect(body.message).toContain("2 issue(s) were skipped because their history is too large");
    expect(body.performance_backfill.oversized).toHaveLength(2);
  });

  it("refuses a second whole-table run with 409", async () => {
    run.mockRejectedValueOnce(new BackfillAlreadyRunningError());
    const res = await post();
    expect(res.status).toBe(409);
    expect((await res.json()).success).toBe(false);
  });

  it("a failed batch is a generic 500 that still hands back the cursor to resume from, and leaks no internals", async () => {
    run.mockRejectedValueOnce(new BackfillBatchError("Batch 3 failed: relation jira_issues secret detail", "OPUS-0010", 3, 10, "r1"));
    const res = await post();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toMatchObject({ success: false, message: "Performance backfill failed. Please check server logs.", next_cursor: "OPUS-0010" });
    expect(JSON.stringify(body)).not.toContain("secret detail");
  });

  it("any other error is the same generic 500", async () => {
    run.mockRejectedValueOnce(new Error("boom"));
    const res = await post();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, message: "Performance backfill failed. Please check server logs." });
  });
});
