import { describe, expect, it, vi } from "vitest";
import { ACTION_COPY, actionReducer, submitDeletionAction, type ActionState } from "./deletionAction";

const idle: ActionState = { phase: "idle" };

describe("actionReducer: there is no one-click path", () => {
  it("only walks idle -> confirming -> submitting -> done", () => {
    let s = actionReducer(idle, { type: "ask" });
    expect(s.phase).toBe("confirming");
    s = actionReducer(s, { type: "submit" });
    expect(s.phase).toBe("submitting");
    s = actionReducer(s, { type: "succeeded", message: "ok" });
    expect(s).toEqual({ phase: "done", message: "ok" });
  });

  it("cannot submit without asking first, and a stray result does nothing", () => {
    expect(actionReducer(idle, { type: "submit" })).toBe(idle);
    expect(actionReducer(idle, { type: "succeeded", message: "x" })).toBe(idle);
    expect(actionReducer(idle, { type: "failed", message: "x" })).toBe(idle);
  });

  it("cancel returns to idle; a failure can be dismissed or retried but never submits by itself", () => {
    const confirming = actionReducer(idle, { type: "ask" });
    expect(actionReducer(confirming, { type: "cancel" })).toEqual(idle);
    const failed = actionReducer(actionReducer(confirming, { type: "submit" }), { type: "failed", message: "boom" });
    expect(failed).toEqual({ phase: "error", message: "boom" });
    expect(actionReducer(failed, { type: "submit" })).toBe(failed);
    expect(actionReducer(failed, { type: "ask" }).phase).toBe("confirming");
    expect(actionReducer(failed, { type: "cancel" })).toEqual(idle);
  });

  it("cannot be cancelled or re-asked while submitting", () => {
    const submitting = actionReducer(actionReducer(idle, { type: "ask" }), { type: "submit" });
    expect(actionReducer(submitting, { type: "cancel" })).toBe(submitting);
    expect(actionReducer(submitting, { type: "ask" })).toBe(submitting);
  });
});

describe("confirmation copy", () => {
  it("says what will happen, naming the issue", () => {
    expect(ACTION_COPY.mark_deleted.title("CHK-9")).toBe("Mark CHK-9 as deleted?");
    expect(ACTION_COPY.mark_deleted.body).toMatch(/Jira is checked first/);
    expect(ACTION_COPY.mark_deleted.body).toMatch(/Your name and the time are recorded/);
    expect(ACTION_COPY.restore.body).toMatch(/checked against Jira again/);
  });
});

describe("submitDeletionAction", () => {
  const reply = (status: number, body: unknown) => vi.fn(async () => ({ ok: status < 300, status, json: async () => body }) as Response);

  it("posts the action with confirm: true as JSON to the issue's endpoint", async () => {
    const f = reply(200, { success: true });
    const r = await submitDeletionAction("CHK-9", "mark_deleted", f as unknown as typeof fetch);
    expect(r).toEqual({ ok: true, message: "CHK-9 was marked as deleted." });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/qa/tracker/CHK-9/deletion");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body as string)).toEqual({ action: "mark_deleted", confirm: true });
  });

  it("surfaces the server's message, and asks the page to refresh when Jira still has the issue", async () => {
    const r = await submitDeletionAction("CHK-9", "mark_deleted", reply(409, { success: false, message: "Jira still has this issue", cleared: true }) as unknown as typeof fetch);
    expect(r).toEqual({ ok: false, message: "Jira still has this issue", refresh: true });
    const forbidden = await submitDeletionAction("CHK-9", "restore", reply(403, { success: false, message: "Forbidden." }) as unknown as typeof fetch);
    expect(forbidden).toEqual({ ok: false, message: "Forbidden.", refresh: false });
  });

  it("a network failure changes nothing and says so", async () => {
    const r = await submitDeletionAction("CHK-9", "restore", (async () => { throw new Error("offline"); }) as unknown as typeof fetch);
    expect(r).toEqual({ ok: false, message: "Could not reach the server; nothing was changed.", refresh: false });
  });
});

describe("force delete (the administrator's Delete on any active row)", () => {
  it("is a soft delete, says so, and warns that a sync can restore it", () => {
    expect(ACTION_COPY.force_delete.button).toBe("Delete");
    expect(ACTION_COPY.force_delete.title("CHK-9")).toBe("Delete CHK-9?");
    expect(ACTION_COPY.force_delete.body).toMatch(/soft delete/);
    expect(ACTION_COPY.force_delete.body).toMatch(/next sync that returns it will restore it/);
  });

  it("posts mark_deleted with force: true and surfaces the server's warning", async () => {
    const f = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true, warning: "Jira still has this issue, so the next sync that returns it will restore it." }) }) as Response);
    const r = await submitDeletionAction("CHK-9", "force_delete", f as unknown as typeof fetch);
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ action: "mark_deleted", confirm: true, force: true });
    expect(r).toMatchObject({ ok: true, warning: expect.stringMatching(/restore it/) });
    expect((r as { message: string }).message).toMatch(/CHK-9 was deleted/);
  });
});
