import type { EditChanges, EditOptions, EditSnapshot, EditValues } from "@/lib/performance/rowEditTypes";

// Client logic of the administrator row editor, free of React so it can be tested without a DOM.

export const EDIT_WARNING =
  "This writes directly to the database. Jira can overwrite it the next time it reports a change to this issue, and dashboards that read " +
  "Jira history will not show it. Every edit is recorded with your name.";

/** A draft keeps dates as YYYY-MM-DD (what a date input holds) and labels as one comma-separated string. */
export type Draft = {
  summary: string; statusId: string; issueTypeId: string; assigneeId: string; reporterId: string; ownerId: string;
  parentKey: string; parentSummary: string; severityId: string; serviceId: string; labels: string; description: string;
  createdDate: string; endDate: string;
};

const idStr = (v: number | null) => (v == null ? "" : String(v));
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "");

export function draftFrom(v: EditValues): Draft {
  return {
    summary: v.summary, statusId: idStr(v.statusId), issueTypeId: idStr(v.issueTypeId), assigneeId: idStr(v.assigneeId), reporterId: idStr(v.reporterId),
    ownerId: idStr(v.ownerId), parentKey: v.parentKey ?? "", parentSummary: v.parentSummary ?? "", severityId: idStr(v.severityId), serviceId: idStr(v.serviceId),
    labels: v.labels.join(", "), description: v.description ?? "", createdDate: day(v.createdDate), endDate: day(v.endDate),
  };
}

export const parseLabels = (text: string): string[] => [...new Set(text.split(",").map((l) => l.trim()).filter(Boolean))];

/** Only what the administrator actually changed. Dates compare by day, so an untouched date keeps its original time of day. */
export function diffChanges(original: EditValues, draft: Draft): EditChanges {
  const before = draftFrom(original);
  const out: Record<string, unknown> = {};
  const idField = (k: "statusId" | "issueTypeId" | "assigneeId" | "reporterId" | "ownerId" | "severityId" | "serviceId", nullable: boolean) => {
    if (draft[k] === before[k]) return;
    out[k] = draft[k] === "" ? (nullable ? null : undefined) : Number(draft[k]);
    if (out[k] === undefined) delete out[k];
  };
  if (draft.summary !== before.summary) out.summary = draft.summary;
  idField("statusId", false);
  idField("issueTypeId", false);
  idField("assigneeId", true);
  idField("reporterId", true);
  idField("ownerId", true);
  idField("severityId", true);
  idField("serviceId", true);
  if (draft.parentKey.trim() !== before.parentKey) out.parentKey = draft.parentKey.trim() === "" ? null : draft.parentKey.trim();
  if (draft.parentSummary !== before.parentSummary) out.parentSummary = draft.parentSummary === "" ? null : draft.parentSummary;
  if (JSON.stringify(parseLabels(draft.labels)) !== JSON.stringify(original.labels)) out.labels = parseLabels(draft.labels);
  if (draft.description !== before.description) out.description = draft.description;
  if (draft.createdDate !== before.createdDate && draft.createdDate !== "") out.createdDate = draft.createdDate;
  if (draft.endDate !== before.endDate) out.endDate = draft.endDate === "" ? null : draft.endDate;
  return out as EditChanges;
}

// ---- state machine ----------------------------------------------------------------------------------------------------------------

export type EditorState =
  | { phase: "closed" }
  | { phase: "loading" }
  | { phase: "editing"; error?: string; fields?: Record<string, string> }
  | { phase: "saving" };

export type EditorEvent =
  | { type: "open" }
  | { type: "loaded" }
  | { type: "loadFailed"; message: string }
  | { type: "save" }
  | { type: "saved" }
  | { type: "saveFailed"; message: string; fields?: Record<string, string> }
  | { type: "close" };

export function editorReducer(state: EditorState, event: EditorEvent): EditorState {
  switch (event.type) {
    case "open":
      return state.phase === "closed" ? { phase: "loading" } : state;
    case "loaded":
      return state.phase === "loading" ? { phase: "editing" } : state;
    case "loadFailed":
      return state.phase === "loading" ? { phase: "closed" } : state;
    case "save":
      return state.phase === "editing" ? { phase: "saving" } : state;
    case "saved":
      return state.phase === "saving" ? { phase: "closed" } : state;
    case "saveFailed":
      return state.phase === "saving" ? { phase: "editing", error: event.message, fields: event.fields } : state;
    case "close":
      return state.phase === "editing" || state.phase === "loading" ? { phase: "closed" } : state;
  }
}

// ---- requests ---------------------------------------------------------------------------------------------------------------------

export type LoadResult = { ok: true; snapshot: EditSnapshot; options: EditOptions } | { ok: false; message: string };

export async function loadRowForEdit(key: string, fetchImpl: typeof fetch = fetch): Promise<LoadResult> {
  try {
    const res = await fetchImpl(`/api/qa/tracker/${encodeURIComponent(key)}/edit`);
    const body = (await res.json().catch(() => ({}))) as Partial<EditSnapshot> & { success?: boolean; message?: string; options?: EditOptions };
    if (!res.ok || !body.success || !body.values || !body.version || !body.options) return { ok: false, message: body.message ?? `Could not load the issue (${res.status}).` };
    return { ok: true, snapshot: { key, version: body.version, values: body.values, state: body.state ?? "active" }, options: body.options };
  } catch {
    return { ok: false, message: "Could not reach the server." };
  }
}

export type SaveResult = { ok: true; changed: string[] } | { ok: false; message: string; fields?: Record<string, string>; conflict: boolean };

export async function submitRowEdit(key: string, version: string, changes: EditChanges, fetchImpl: typeof fetch = fetch): Promise<SaveResult> {
  try {
    const res = await fetchImpl(`/api/qa/tracker/${encodeURIComponent(key)}/edit`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version, changes, confirm: true }),
    });
    const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string; fields?: Record<string, string>; changed?: string[] };
    if (res.ok && body.success) return { ok: true, changed: body.changed ?? [] };
    return { ok: false, message: body.message ?? `The edit failed (${res.status}).`, fields: body.fields, conflict: res.status === 409 };
  } catch {
    return { ok: false, message: "Could not reach the server; nothing was changed.", conflict: false };
  }
}
