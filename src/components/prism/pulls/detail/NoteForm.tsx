"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { activeMention, filterPeople, type Person } from "@/lib/prism/pulls/mentions";
import { useMentionPeople } from "./MentionPeople";
import { requestJson } from "@/components/prism/api";
import { isImeComposing } from "@/lib/imeKey";

const MAX = 10_000;
const field = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500";
const primary = "rounded-lg bg-indigo-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-800 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500";
const ghost = "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500";

const send = (url: string, method: string, body?: object) => requestJson(url, { method, body, fallback: "Could not save." });

/** The box to write a new comment, a reply (`parentId`) or an edit (`noteId` + `initial`). Dashboard only: nothing is sent to GitHub. */
export function NoteForm({ pullRequestId, parentId, noteId, location, initial = "", label, submitLabel, onDone }: { pullRequestId: number; parentId?: number; noteId?: number; location?: { path: string; line: number; side: "L" | "R"; commitSha: string | null }; initial?: string; label: string; submitLabel: string; onDone?: () => void }) {
  const router = useRouter();
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const people = useMentionPeople();
  const area = useRef<HTMLTextAreaElement | null>(null);
  const listId = useId();
  // The @-picker: what is being typed after an "@" at the caret, the people it could be, and the highlighted one. Only a convenience that types the name.
  const [pick, setPick] = useState<{ start: number; items: Person[]; index: number } | null>(null);

  function refreshPicker(value: string, caret: number) {
    const m = people.length > 0 ? activeMention(value, caret) : null;
    const items = m ? filterPeople(people, m.query) : [];
    setPick(m && items.length > 0 ? { start: m.start, items, index: 0 } : null);
  }
  function choose(p: Person) {
    const el = area.current;
    if (!pick || !el) return;
    const caret = el.selectionStart ?? text.length;
    const next = `${text.slice(0, pick.start)}@${p.name} ${text.slice(caret)}`;
    const at = pick.start + p.name.length + 2;
    setText(next);
    setPick(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(at, at);
    });
  }
  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (!pick || isImeComposing(e.nativeEvent)) return; // while an IME composes, Enter and the arrows are its own
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setPick({ ...pick, index: (pick.index + (e.key === "ArrowDown" ? 1 : pick.items.length - 1)) % pick.items.length });
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      choose(pick.items[pick.index]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setPick(null);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const base = `/api/prism/pull-requests/${pullRequestId}/notes`;
    const r = noteId ? await send(`${base}/${noteId}`, "PATCH", { body: text }) : await send(base, "POST", { body: text, ...(parentId ? { parentId } : {}), ...(location ? { location } : {}) });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    if (!noteId) setText("");
    onDone?.();
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="space-y-2">
      <div className="relative">
        <label className="block text-sm font-medium text-slate-700">
          <span className="sr-only">{label}</span>
          <textarea
            ref={area}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              refreshPicker(e.target.value, e.target.selectionStart ?? e.target.value.length);
            }}
            onKeyDown={onKeyDown}
            onBlur={() => setPick(null)}
            maxLength={MAX}
            rows={parentId || noteId ? 3 : 4}
            placeholder={people.length > 0 ? `${label} Type @ to mention someone` : label}
            className={field}
            disabled={busy}
            role={pick ? "combobox" : undefined}
            aria-expanded={pick ? true : undefined}
            aria-controls={pick ? listId : undefined}
            aria-activedescendant={pick ? `${listId}-${pick.index}` : undefined}
            aria-autocomplete={pick ? "list" : undefined}
          />
        </label>
        {pick && (
          <ul id={listId} role="listbox" aria-label="People to mention" className="absolute left-2 top-full z-20 mt-1 max-h-56 w-64 overflow-auto rounded-lg border border-slate-200 bg-white py-1 text-sm shadow-lg">
            {pick.items.map((p, i) => (
              <li key={p.id} id={`${listId}-${i}`} role="option" aria-selected={i === pick.index}
                // mousedown, not click: the textarea would lose focus (and close the list) before a click lands
                onMouseDown={(e) => { e.preventDefault(); choose(p); }}
                className={`cursor-pointer px-3 py-1.5 ${i === pick.index ? "bg-indigo-50 text-indigo-900" : "text-slate-800 hover:bg-slate-50"}`}>
                @{p.name}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex items-center gap-2">
        <button type="submit" disabled={busy || text.trim() === ""} className={primary}>
          {busy ? "Saving…" : submitLabel}
        </button>
        {onDone && (
          <button type="button" onClick={onDone} disabled={busy} className={ghost}>
            Cancel
          </button>
        )}
        <span className="ml-auto text-xs text-slate-500">Markdown supported</span>
      </div>
      <p role="alert" className={error ? "text-xs text-red-700" : "sr-only"}>
        {error ?? ""}
      </p>
    </form>
  );
}

/** Resolve a thread, or open it again. */
export function ResolveButton({ pullRequestId, noteId, resolved }: { pullRequestId: number; noteId: number; resolved: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function toggle() {
    setBusy(true);
    setError(null);
    const r = await send(`/api/prism/pull-requests/${pullRequestId}/notes/${noteId}`, "PATCH", { resolved: !resolved });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    router.refresh();
  }
  return (
    <div>
      <button type="button" onClick={toggle} disabled={busy} className={ghost}>
        {resolved ? "Reopen thread" : "Resolve thread"}
      </button>
      <p role="alert" className={error ? "mt-1 text-xs text-red-700" : "sr-only"}>
        {error ?? ""}
      </p>
    </div>
  );
}

/** Reply / Edit / Delete for one comment. Which of them appear is decided by the server and passed in. */
export function NoteActions({ pullRequestId, noteId, parentId, body, canReply, canEdit, canDelete }: { pullRequestId: number; noteId: number; parentId: number | null; body: string; canReply: boolean; canEdit: boolean; canDelete: boolean }) {
  const router = useRouter();
  const [mode, setMode] = useState<null | "reply" | "edit">(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    if (!window.confirm("Delete this comment? This cannot be undone.")) return;
    setBusy(true);
    setError(null);
    const r = await send(`/api/prism/pull-requests/${pullRequestId}/notes/${noteId}`, "DELETE");
    setBusy(false);
    if (!r.ok) return setError(r.message);
    router.refresh();
  }

  const link = "text-xs font-medium text-slate-600 hover:text-slate-900 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded";
  return (
    <div className="mt-2">
      {mode === null && (
        <div className="flex gap-3">
          {canReply && (
            <button type="button" className={link} onClick={() => setMode("reply")}>
              Reply
            </button>
          )}
          {canEdit && (
            <button type="button" className={link} onClick={() => setMode("edit")}>
              Edit
            </button>
          )}
          {canDelete && (
            <button type="button" className={link + " hover:!text-red-700"} onClick={remove} disabled={busy}>
              Delete
            </button>
          )}
        </div>
      )}
      {mode === "reply" && <NoteForm pullRequestId={pullRequestId} parentId={noteId} label="Write a reply…" submitLabel="Reply" onDone={() => setMode(null)} />}
      {mode === "edit" && <NoteForm pullRequestId={pullRequestId} noteId={noteId} parentId={parentId ?? undefined} initial={body} label="Edit your comment" submitLabel="Save" onDone={() => setMode(null)} />}
      <p role="alert" className={error ? "mt-1 text-xs text-red-700" : "sr-only"}>
        {error ?? ""}
      </p>
    </div>
  );
}
