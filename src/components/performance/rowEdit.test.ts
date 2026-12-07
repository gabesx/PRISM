import { describe, expect, it, vi } from "vitest";
import type { EditValues } from "@/lib/performance/rowEditTypes";
import { diffChanges, draftFrom, editorReducer, loadRowForEdit, parseLabels, submitRowEdit, type EditorState } from "./rowEdit";

const values = (over: Partial<EditValues> = {}): EditValues => ({
  summary: "Checkout fails", statusId: 3, issueTypeId: 1, assigneeId: 5, reporterId: null, ownerId: null, parentKey: "CHK-100", parentSummary: "Epic", severityId: null, serviceId: 9,
  labels: ["ac-related", "pay"], description: "Steps: open cart", createdDate: "2026-03-01T08:30:00.000Z", endDate: null, ...over,
});

describe("diffChanges", () => {
  it("an untouched form changes nothing, whatever the stored time of day", () => {
    expect(diffChanges(values(), draftFrom(values()))).toEqual({});
  });

  it("returns only what changed, with ids as numbers and empty choices as null", () => {
    const d = { ...draftFrom(values()), summary: "New", statusId: "4", assigneeId: "", severityId: "2", labels: "pay, new , pay", endDate: "2026-04-02" };
    expect(diffChanges(values(), d)).toEqual({ summary: "New", statusId: 4, assigneeId: null, severityId: 2, labels: ["pay", "new"], endDate: "2026-04-02" });
  });

  it("required choices cannot be emptied; the created date cannot be blanked", () => {
    const d = { ...draftFrom(values()), statusId: "", issueTypeId: "", createdDate: "" };
    expect(diffChanges(values(), d)).toEqual({});
  });

  it("clears the parent / end date with null, and treats null vs empty description as no change", () => {
    const d = { ...draftFrom(values({ endDate: "2026-04-01T00:00:00.000Z" })), parentKey: "", parentSummary: "", endDate: "" };
    expect(diffChanges(values({ endDate: "2026-04-01T00:00:00.000Z" }), d)).toEqual({ parentKey: null, parentSummary: null, endDate: null });
    expect(diffChanges(values({ description: null }), { ...draftFrom(values({ description: null })) })).toEqual({});
    expect(diffChanges(values({ description: null }), { ...draftFrom(values({ description: null })), description: "now has text" })).toEqual({ description: "now has text" });
  });

  it("parseLabels trims, drops empties and duplicates", () => {
    expect(parseLabels(" a, ,b,a ,, c")).toEqual(["a", "b", "c"]);
  });
});

describe("editorReducer", () => {
  const closed: EditorState = { phase: "closed" };
  it("closed -> loading -> editing -> saving -> closed", () => {
    let s = editorReducer(closed, { type: "open" });
    expect(s.phase).toBe("loading");
    s = editorReducer(s, { type: "loaded" });
    expect(s.phase).toBe("editing");
    s = editorReducer(s, { type: "save" });
    expect(s.phase).toBe("saving");
    expect(editorReducer(s, { type: "saved" })).toEqual(closed);
  });
  it("a failed load closes; a failed save returns to editing with the message and field errors; saving cannot be closed", () => {
    expect(editorReducer(editorReducer(closed, { type: "open" }), { type: "loadFailed", message: "x" })).toEqual(closed);
    const saving = editorReducer(editorReducer(editorReducer(closed, { type: "open" }), { type: "loaded" }), { type: "save" });
    expect(editorReducer(saving, { type: "close" })).toBe(saving);
    expect(editorReducer(saving, { type: "saveFailed", message: "bad", fields: { summary: "too long" } })).toEqual({ phase: "editing", error: "bad", fields: { summary: "too long" } });
  });
  it("cannot save without editing, or save twice", () => {
    expect(editorReducer(closed, { type: "save" })).toBe(closed);
    const saving: EditorState = { phase: "saving" };
    expect(editorReducer(saving, { type: "save" })).toBe(saving);
  });
});

describe("requests", () => {
  const reply = (status: number, body: unknown) => vi.fn(async () => ({ ok: status < 300, status, json: async () => body }) as Response);

  it("loadRowForEdit returns the snapshot and options, or the server's message", async () => {
    const ok = await loadRowForEdit("CHK-1", reply(200, { success: true, version: "v1", state: "active", values: values(), options: { statuses: [], issueTypes: [], severities: [], services: [], people: [] } }) as unknown as typeof fetch);
    expect(ok).toMatchObject({ ok: true, snapshot: { key: "CHK-1", version: "v1" } });
    expect(await loadRowForEdit("CHK-1", reply(403, { success: false, message: "Forbidden." }) as unknown as typeof fetch)).toEqual({ ok: false, message: "Forbidden." });
    expect(await loadRowForEdit("CHK-1", (async () => { throw new Error("x"); }) as unknown as typeof fetch)).toEqual({ ok: false, message: "Could not reach the server." });
  });

  it("submitRowEdit PATCHes the version and only the changes, with confirm: true", async () => {
    const f = reply(200, { success: true, changed: ["summary"] });
    expect(await submitRowEdit("CHK-1", "v1", { summary: "New" }, f as unknown as typeof fetch)).toEqual({ ok: true, changed: ["summary"] });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/qa/tracker/CHK-1/edit");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ version: "v1", changes: { summary: "New" }, confirm: true });
  });

  it("surfaces field errors and flags a conflict", async () => {
    const bad = await submitRowEdit("CHK-1", "v1", {}, reply(422, { success: false, message: "Some fields are not valid.", fields: { parentKey: "an issue key" } }) as unknown as typeof fetch);
    expect(bad).toEqual({ ok: false, message: "Some fields are not valid.", fields: { parentKey: "an issue key" }, conflict: false });
    const conflict = await submitRowEdit("CHK-1", "v1", {}, reply(409, { success: false, message: "This issue changed" }) as unknown as typeof fetch);
    expect(conflict).toMatchObject({ ok: false, conflict: true });
    expect(await submitRowEdit("CHK-1", "v1", {}, (async () => { throw new Error("x"); }) as unknown as typeof fetch)).toMatchObject({ ok: false, conflict: false, message: expect.stringMatching(/nothing was changed/) });
  });
});
