"use client";

import { useState } from "react";

export type SavedScope = {
  id: number;
  projectKey: string;
  release: string;
  year: number | null;
  squad: string;
  sourceUrl: string;
  inScope: string[];
  outOfScope: string[];
};

const BUTTON = "rounded-full border border-slate-300 px-3 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50";
const BUTTON_PRIMARY =
  "rounded-full border border-slate-900 bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-700 disabled:opacity-50";
const FIELD =
  "w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-400";
const LABEL = "text-xs font-semibold uppercase tracking-wide text-slate-500";

const toLines = (items: string[]) => items.join("\n");
const fromLines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.replace(/^\s*[-*•]\s*/, "").trim())
    .filter(Boolean);

export default function ScopeSection({
  initial,
  squadOptions,
  onSaved,
}: {
  initial: SavedScope | null;
  squadOptions: string[];
  onSaved: (scope: SavedScope) => void;
}) {
  const [id, setId] = useState(initial?.id ?? null);
  const [projectKey, setProjectKey] = useState(initial?.projectKey ?? "");
  const [release, setRelease] = useState(initial?.release ?? "");
  // A new document starts in the current year; an older one with no year stays blank until someone sets it.
  const [year, setYear] = useState(initial ? (initial.year === null ? "" : String(initial.year)) : String(new Date().getFullYear()));
  const [squad, setSquad] = useState(initial?.squad ?? "");
  const [sourceUrl, setSourceUrl] = useState(initial?.sourceUrl ?? "");
  const [inScope, setInScope] = useState(toLines(initial?.inScope ?? []));
  const [outOfScope, setOutOfScope] = useState(toLines(initial?.outOfScope ?? []));
  const [busy, setBusy] = useState<"fetch" | "save" | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  async function fetchDraft() {
    setBusy("fetch");
    setNotice(null);
    try {
      const res = await fetch("/api/qa/test-report-completion/scope-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: sourceUrl }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setNotice({ ok: false, text: json.message ?? "Failed to fetch the draft." });
      } else {
        setInScope(toLines(json.inScope));
        setOutOfScope(toLines(json.outOfScope));
        if (!projectKey.trim() && json.projectKey) setProjectKey(json.projectKey);
        setNotice({ ok: true, text: `Draft loaded from "${json.title}". Edit it, then save.` });
      }
    } catch {
      setNotice({ ok: false, text: "Network error. Please try again." });
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    setBusy("save");
    setNotice(null);
    try {
      const res = await fetch("/api/qa/test-report-completion/scope", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, projectKey, release, year: year.trim(), squad, sourceUrl, inScope: fromLines(inScope), outOfScope: fromLines(outOfScope) }),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setId(json.id);
        setProjectKey(json.projectKey);
        setRelease(json.release);
        onSaved({
          id: json.id,
          projectKey: json.projectKey,
          release: json.release,
          year: json.year,
          squad: json.squad,
          sourceUrl: sourceUrl.trim(),
          inScope: fromLines(inScope),
          outOfScope: fromLines(outOfScope),
        });
        setNotice({ ok: true, text: "Saved." });
      } else {
        setNotice({ ok: false, text: json.message ?? "Failed to save." });
      }
    } catch {
      setNotice({ ok: false, text: "Network error. Please try again." });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mt-4 space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[140px_minmax(0,1fr)_110px_minmax(0,220px)]">
        <label className="space-y-1">
          <span className={LABEL}>Project key</span>
          <input className={FIELD} value={projectKey} maxLength={20} placeholder="ABC" onChange={(e) => setProjectKey(e.target.value.toUpperCase())} />
        </label>
        <label className="space-y-1">
          <span className={LABEL}>Release</span>
          <input className={FIELD} value={release} maxLength={120} onChange={(e) => setRelease(e.target.value)} />
        </label>
        <label className="space-y-1">
          <span className={LABEL}>Year</span>
          <input className={FIELD} type="number" inputMode="numeric" min={2000} max={2100} value={year} placeholder="2026" onChange={(e) => setYear(e.target.value)} />
        </label>
        <label className="space-y-1">
          <span className={LABEL}>Squad</span>
          <input className={FIELD} list="trc-squads" value={squad} maxLength={80} placeholder="Optional" onChange={(e) => setSquad(e.target.value)} />
          <datalist id="trc-squads">
            {squadOptions.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </label>
        <label className="space-y-1 sm:col-span-2 lg:col-span-4">
          <span className={LABEL}>Epic or PRD link</span>
          <div className="flex gap-2">
            <input
              className={FIELD}
              value={sourceUrl}
              maxLength={500}
              placeholder="https://…atlassian.net/browse/ABC-123"
              onChange={(e) => setSourceUrl(e.target.value)}
            />
            <button type="button" className={BUTTON} disabled={busy !== null || !sourceUrl.trim()} onClick={fetchDraft}>
              {busy === "fetch" ? "Fetching…" : "Fetch draft"}
            </button>
          </div>
        </label>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <label className="space-y-1">
          <span className={LABEL}>1.1 In Scope (one per line)</span>
          <textarea className={FIELD} rows={10} value={inScope} onChange={(e) => setInScope(e.target.value)} />
        </label>
        <label className="space-y-1">
          <span className={LABEL}>1.2 Out of Scope (one per line)</span>
          <textarea className={FIELD} rows={10} value={outOfScope} onChange={(e) => setOutOfScope(e.target.value)} />
        </label>
      </div>
      <div className="flex items-center gap-3 border-t border-slate-100 pt-4">
        <button type="button" className={BUTTON_PRIMARY} disabled={busy !== null || !release.trim() || !projectKey.trim()} onClick={save}>
          {busy === "save" ? "Saving…" : "Save"}
        </button>
        {notice && <span className={`text-xs ${notice.ok ? "text-emerald-700" : "text-red-600"}`}>{notice.text}</span>}
      </div>
    </div>
  );
}
