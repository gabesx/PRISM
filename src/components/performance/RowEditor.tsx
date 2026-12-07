"use client";

import { useReducer, useState } from "react";
import type { EditOptions, EditSnapshot, Option } from "@/lib/performance/rowEditTypes";
import { EDIT_WARNING, diffChanges, draftFrom, editorReducer, loadRowForEdit, submitRowEdit, type Draft, type EditorState } from "./rowEdit";

const INPUT = "w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-800";
const LABEL = "mb-1 block text-xs font-semibold text-slate-600";

function Select({ value, onChange, options, none, error, id }: { value: string; onChange: (v: string) => void; options: Option[]; none?: string; error?: string; id: string }) {
  return (
    <>
      <select id={id} className={INPUT} value={value} onChange={(e) => onChange(e.target.value)}>
        {none !== undefined && <option value="">{none}</option>}
        {options.map((o) => (
          <option key={o.id} value={String(o.id)}>
            {o.name}
          </option>
        ))}
      </select>
      {error && <div className="mt-0.5 text-xs text-red-700">{error}</div>}
    </>
  );
}

/** Administrator-only editor for one tracker row. Opens a dialog, loads the row's current values, saves only what changed. */
export default function RowEditor({ issueKey, onSaved }: { issueKey: string; onSaved?: () => void }) {
  const [state, dispatch] = useReducer(editorReducer, { phase: "closed" } as EditorState);
  const [snapshot, setSnapshot] = useState<EditSnapshot | null>(null);
  const [options, setOptions] = useState<EditOptions | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  async function open() {
    setLoadError(null);
    dispatch({ type: "open" });
    const r = await loadRowForEdit(issueKey);
    if (!r.ok) {
      setLoadError(r.message);
      dispatch({ type: "loadFailed", message: r.message });
      return;
    }
    setSnapshot(r.snapshot);
    setOptions(r.options);
    setDraft(draftFrom(r.snapshot.values));
    dispatch({ type: "loaded" });
  }

  const changes = snapshot && draft ? diffChanges(snapshot.values, draft) : {};
  const changedCount = Object.keys(changes).length;

  async function save() {
    if (!snapshot || changedCount === 0) return;
    dispatch({ type: "save" });
    const r = await submitRowEdit(issueKey, snapshot.version, changes);
    if (r.ok) {
      dispatch({ type: "saved" });
      onSaved?.();
    } else {
      dispatch({ type: "saveFailed", message: r.message, fields: r.fields });
      if (r.conflict) onSaved?.(); // the row changed underneath: reload the list so the next open starts from the current values
    }
  }

  const set = (k: keyof Draft) => (v: string) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  const err = (k: string) => (state.phase === "editing" ? state.fields?.[k] : undefined);

  return (
    <>
      <button
        type="button"
        onClick={open}
        disabled={state.phase === "loading"}
        className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
      >
        {state.phase === "loading" ? "Loading…" : "Edit"}
      </button>
      {loadError && state.phase === "closed" && (
        <div role="alert" className="mt-1 max-w-[14rem] text-xs text-red-700">
          {loadError}
        </div>
      )}
      {(state.phase === "editing" || state.phase === "saving") && snapshot && options && draft && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4" role="dialog" aria-modal="true" aria-label={`Edit ${issueKey}`}>
          <div className="my-6 w-full max-w-3xl rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="mb-1 flex items-center justify-between">
              <h2 className="text-lg font-semibold text-slate-900">Edit {issueKey}</h2>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{snapshot.state === "active" ? "Active" : snapshot.state === "candidate" ? "Potentially deleted" : "Deleted"}</span>
            </div>
            <p className="mb-3 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-slate-800">{EDIT_WARNING}</p>
            {state.phase === "editing" && state.error && (
              <div role="alert" className="mb-3 rounded-md border border-red-200 bg-red-50 p-2.5 text-sm text-red-700">
                {state.error}
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className={LABEL} htmlFor="re-summary">Summary</label>
                <input id="re-summary" className={INPUT} value={draft.summary} onChange={(e) => set("summary")(e.target.value)} />
                {err("summary") && <div className="mt-0.5 text-xs text-red-700">{err("summary")}</div>}
              </div>
              <div>
                <label className={LABEL} htmlFor="re-status">Status</label>
                <Select id="re-status" value={draft.statusId} onChange={set("statusId")} options={options.statuses} error={err("statusId")} />
              </div>
              <div>
                <label className={LABEL} htmlFor="re-type">Issue type</label>
                <Select id="re-type" value={draft.issueTypeId} onChange={set("issueTypeId")} options={options.issueTypes} error={err("issueTypeId")} />
              </div>
              <div>
                <label className={LABEL} htmlFor="re-assignee">Assignee</label>
                <Select id="re-assignee" value={draft.assigneeId} onChange={set("assigneeId")} options={options.people} none="— none —" error={err("assigneeId")} />
              </div>
              <div>
                <label className={LABEL} htmlFor="re-reporter">Reporter</label>
                <Select id="re-reporter" value={draft.reporterId} onChange={set("reporterId")} options={options.people} none="— none —" error={err("reporterId")} />
              </div>
              <div>
                <label className={LABEL} htmlFor="re-owner">Owner / Ownership</label>
                <Select id="re-owner" value={draft.ownerId} onChange={set("ownerId")} options={options.people} none="— none —" error={err("ownerId")} />
              </div>
              <div>
                <label className={LABEL} htmlFor="re-severity">Severity</label>
                <Select id="re-severity" value={draft.severityId} onChange={set("severityId")} options={options.severities} none="— none —" error={err("severityId")} />
              </div>
              <div>
                <label className={LABEL} htmlFor="re-service">Service / Feature</label>
                <Select id="re-service" value={draft.serviceId} onChange={set("serviceId")} options={options.services} none="— none —" error={err("serviceId")} />
              </div>
              <div>
                <label className={LABEL} htmlFor="re-labels">Labels (comma-separated)</label>
                <input id="re-labels" className={INPUT} value={draft.labels} onChange={(e) => set("labels")(e.target.value)} />
                {err("labels") && <div className="mt-0.5 text-xs text-red-700">{err("labels")}</div>}
              </div>
              <div>
                <label className={LABEL} htmlFor="re-parent">Parent key</label>
                <input id="re-parent" className={INPUT} value={draft.parentKey} onChange={(e) => set("parentKey")(e.target.value)} placeholder="ABC-123" />
                {err("parentKey") && <div className="mt-0.5 text-xs text-red-700">{err("parentKey")}</div>}
              </div>
              <div>
                <label className={LABEL} htmlFor="re-parent-summary">Parent summary</label>
                <input id="re-parent-summary" className={INPUT} value={draft.parentSummary} onChange={(e) => set("parentSummary")(e.target.value)} />
              </div>
              <div>
                <label className={LABEL} htmlFor="re-created">Created date</label>
                <input id="re-created" type="date" className={INPUT} value={draft.createdDate} onChange={(e) => set("createdDate")(e.target.value)} />
                {err("createdDate") && <div className="mt-0.5 text-xs text-red-700">{err("createdDate")}</div>}
              </div>
              <div>
                <label className={LABEL} htmlFor="re-end">End date</label>
                <input id="re-end" type="date" className={INPUT} value={draft.endDate} onChange={(e) => set("endDate")(e.target.value)} />
                {err("endDate") && <div className="mt-0.5 text-xs text-red-700">{err("endDate")}</div>}
              </div>
              <div className="sm:col-span-2">
                <label className={LABEL} htmlFor="re-description">Description</label>
                <textarea id="re-description" className={`${INPUT} min-h-40 font-mono`} value={draft.description} onChange={(e) => set("description")(e.target.value)} />
                {err("description") && <div className="mt-0.5 text-xs text-red-700">{err("description")}</div>}
              </div>
            </div>
            <div className="mt-4 flex items-center justify-between gap-3">
              <span className="text-xs text-slate-500">{changedCount === 0 ? "No changes yet." : `${changedCount} field${changedCount === 1 ? "" : "s"} changed.`}</span>
              <div className="flex gap-2">
                <button type="button" onClick={() => dispatch({ type: "close" })} disabled={state.phase === "saving"} className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 disabled:opacity-50">
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={save}
                  disabled={state.phase === "saving" || changedCount === 0}
                  className="rounded-md border border-blue-700 bg-blue-700 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
                >
                  {state.phase === "saving" ? "Saving…" : "Save changes"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
