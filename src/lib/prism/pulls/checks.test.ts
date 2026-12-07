import { describe, expect, it } from "vitest";
import { categorise, safeHttpsUrl, summarizeChecks, type CheckRowIn } from "./checks";

const row = (name: string, status: string, conclusion: string | null, over: Partial<CheckRowIn> = {}): CheckRowIn => ({ kind: "check_run", name, status, conclusion, detailsUrl: null, startedAt: null, completedAt: null, ...over });

describe("categorise", () => {
  it("maps each GitHub result to one honest category; an unknown completed result is never 'passed'", () => {
    expect(categorise("completed", "success")).toBe("passed");
    for (const c of ["failure", "timed_out", "error", "startup_failure"]) expect(categorise("completed", c), c).toBe("failed");
    for (const c of ["cancelled", "action_required", "stale"]) expect(categorise("completed", c), c).toBe("attention");
    for (const c of ["skipped", "neutral"]) expect(categorise("completed", c), c).toBe("skipped");
    expect(categorise("completed", "something_new")).toBe("attention");
    expect(categorise("completed", null)).toBe("attention");
    for (const s of ["queued", "in_progress", "pending"]) expect(categorise(s, null), s).toBe("running");
    expect(categorise("in_progress", "success")).toBe("running"); // a result on an unfinished check does not count
  });
});

describe("summarizeChecks: the headline", () => {
  it("says passed only when every reported check passed (skipped and neutral allowed) and the list is complete", () => {
    expect(summarizeChecks([row("a", "completed", "success"), row("b", "completed", "skipped"), row("c", "completed", "neutral")], false).overall).toBe("passed");
  });
  it("is failed if any check failed, even when others are still running or passed", () => {
    expect(summarizeChecks([row("a", "completed", "success"), row("b", "in_progress", null), row("c", "completed", "failure")], false).overall).toBe("failed");
  });
  it("is running while any check is queued or in progress (nothing is green yet)", () => {
    expect(summarizeChecks([row("a", "completed", "success"), row("b", "queued", null)], false).overall).toBe("running");
  });
  it("needs attention for cancelled, action required or unknown results", () => {
    expect(summarizeChecks([row("a", "completed", "success"), row("b", "completed", "cancelled")], false).overall).toBe("attention");
  });
  it("is 'incomplete', not passed, when more checks exist than were read", () => {
    expect(summarizeChecks([row("a", "completed", "success")], true).overall).toBe("incomplete");
  });
  it("is 'none' with no checks at all: never a green headline for nothing", () => {
    expect(summarizeChecks([], false).overall).toBe("none");
    expect(summarizeChecks([], true).overall).toBe("none");
  });
  it("counts each category and lists failures first, then running, attention, passed, skipped", () => {
    const s = summarizeChecks([row("z-pass", "completed", "success"), row("a-skip", "completed", "skipped"), row("m-run", "queued", null), row("b-fail", "completed", "failure"), row("c-cancel", "completed", "cancelled")], false);
    expect(s.items.map((i) => i.name)).toEqual(["b-fail", "m-run", "c-cancel", "z-pass", "a-skip"]);
    expect(s.counts).toEqual({ failed: 1, running: 1, attention: 1, passed: 1, skipped: 1 });
    expect(s.total).toBe(5);
  });
  it("computes durations only from a consistent start and finish", () => {
    const t0 = new Date("2026-11-08T10:00:00Z");
    const s = summarizeChecks([row("ok", "completed", "success", { startedAt: t0, completedAt: new Date(t0.getTime() + 95_000) }), row("backwards", "completed", "success", { startedAt: t0, completedAt: new Date(t0.getTime() - 1000) }), row("open", "in_progress", null, { startedAt: t0 })], false);
    const d = Object.fromEntries(s.items.map((i) => [i.name, i.durationSeconds]));
    expect(d).toEqual({ ok: 95, backwards: null, open: null });
  });
});

describe("safeHttpsUrl", () => {
  it("passes only https URLs through", () => {
    expect(safeHttpsUrl("https://github.com/o/r/runs/1")).toBe("https://github.com/o/r/runs/1");
    for (const bad of ["http://insecure.example/", "javascript:alert(1)", "data:text/html,x", "//x.example", "not a url", "", null]) expect(safeHttpsUrl(bad as string | null), String(bad)).toBeNull();
  });
});
