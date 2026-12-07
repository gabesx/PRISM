"use client";

import { useState } from "react";
import { BTN, CARD, INPUT, KIND_META, suggestionsFor, validateName, type ApiResult, type MappingConflict, type MappingKind, type MappingSource, type OrgTypes, type Seen } from "./shared";

export type Write = (method: "POST" | "DELETE", body: { kind: MappingKind; value: string }) => Promise<ApiResult<unknown>>;

export function KindEditor({ kind, label, help, values, seen, canConfigure: canConfigureIn, write, source }: { kind: MappingKind; label: string; help: string; values: string[]; seen: Seen; canConfigure: boolean; write: Write; source?: MappingSource }) {
  // A kind that comes from the organisation settings is read-only here: it is changed in Settings → General, so there is one copy.
  const fromSettings = source === "settings";
  const canConfigure = canConfigureIn && !fromSettings;
  const [text, setText] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const suggestions = suggestionsFor(kind, seen, values).slice(0, 12);
  const id = `qs-map-${kind}`;
  async function add(value: string) {
    const problem = validateName(value);
    if (problem) { setMsg(problem); return; }
    setBusy(true); setMsg(null);
    const r = await write("POST", { kind, value: value.trim() });
    setBusy(false);
    if (r.ok) setText(""); else setMsg(r.message);
  }
  async function remove(value: string) {
    setBusy(true); setMsg(null);
    const r = await write("DELETE", { kind, value });
    setBusy(false);
    if (!r.ok) setMsg(r.message);
  }
  return (
    <div className="space-y-2 rounded-lg border border-slate-200 p-3">
      <div>
        <h3 id={`${id}-h`} className="text-sm font-medium text-slate-800">{label}</h3>
        <p className="text-xs text-slate-500">{help}</p>
        {fromSettings && <p className="mt-1 text-xs font-medium text-blue-800">Defined in Settings → General. Read-only here, so there is a single source of truth.</p>}
      </div>
      {values.length === 0 ? <p className="text-sm text-slate-500">Nothing mapped. Metrics that depend on this are Unavailable.</p> : (
        <ul className="flex flex-wrap gap-1.5" aria-labelledby={`${id}-h`}>
          {values.map((v) => (
            <li key={v} className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-slate-50 py-0.5 pl-2.5 pr-1 text-sm text-slate-800">
              <span className="break-all">{v}</span>
              {canConfigure && <button type="button" className="rounded-full px-1.5 text-slate-500 hover:bg-slate-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 disabled:opacity-50" aria-label={`Remove ${v} from ${label}`} disabled={busy} onClick={() => void remove(v)}>×</button>}
            </li>
          ))}
        </ul>
      )}
      {canConfigure && (
        <div className="space-y-2">
          {suggestions.length > 0 && (
            <div>
              <p className="text-xs text-slate-500">Seen in Jira (click to add):</p>
              <ul className="mt-1 flex flex-wrap gap-1.5">
                {suggestions.map((s) => (
                  <li key={s.name}><button type="button" className="rounded-full border border-dashed border-slate-400 px-2.5 py-0.5 text-xs text-slate-700 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 disabled:opacity-50" disabled={busy} onClick={() => void add(s.name)} aria-label={`Add ${s.name} to ${label}`}>{s.name}{s.hint ? ` (${s.hint})` : ""} · {s.count}</button></li>
                ))}
              </ul>
            </div>
          )}
          <form className="flex flex-wrap items-end gap-2" noValidate onSubmit={(e) => { e.preventDefault(); void add(text); }}>
            <label className="min-w-0 flex-1 text-xs text-slate-600" htmlFor={`${id}-in`}>Add a name
              <input id={`${id}-in`} className={`${INPUT} mt-0.5`} value={text} maxLength={120} onChange={(e) => setText(e.target.value)} />
            </label>
            <button type="submit" className={BTN} disabled={busy || !text.trim()}>Add</button>
          </form>
          <p role="status" aria-live="polite" className="text-xs text-red-700">{msg}</p>
        </div>
      )}
    </div>
  );
}

export default function MappingsSection({ mappings, seen, seenRestricted, canConfigure, gaps, write, mappingSources, org, conflicts }: { mappings: Record<MappingKind, string[]>; seen: Seen; seenRestricted: boolean; canConfigure: boolean; gaps: Record<string, string | null>; write: Write ; mappingSources?: Record<MappingKind, MappingSource>; org?: OrgTypes; conflicts?: MappingConflict[]}) {
  const reasons = Object.values(gaps).filter((g): g is string => !!g);
  return (
    <section className={`${CARD} space-y-3`} aria-labelledby="qs-map-h">
      <h2 id="qs-map-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Source mappings</h2>
      <p className="text-sm text-slate-600">What each Jira name MEANS is decided here, never guessed from a name. With no mapping the metrics that depend on it are Unavailable. Removing a mapping keeps the evidence already materialised; it changes what later runs and reads recognise, so re-run materialisation afterwards.</p>
      {reasons.length > 0 && <ul className="list-disc space-y-0.5 rounded-lg bg-amber-50 p-3 pl-7 text-sm text-amber-800" aria-label="Why some metrics are unavailable">{reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
      {org && (org.defect.length > 0 || org.test.length > 0 || org.container.length > 0) && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900" aria-label="Organisation issue types">
          <p className="font-medium">Organisation issue types (Settings → General)</p>
          <p className="text-xs">These define what a type IS. Phase 6 only assigns a role to them and never keeps a second copy.</p>
          <dl className="mt-1 grid gap-x-4 gap-y-0.5 text-xs sm:grid-cols-3">
            <div><dt className="font-medium">Defect types</dt><dd>{org.defect.join(", ") || "none"}</dd></div>
            <div><dt className="font-medium">Test issue types</dt><dd>{org.test.join(", ") || "none"}</dd></div>
            <div><dt className="font-medium">Container types (never requirements or test evidence)</dt><dd>{org.container.join(", ") || "none"}</dd></div>
          </dl>
        </div>
      )}
      {conflicts && conflicts.length > 0 && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800" aria-label="Mappings that conflict with the organisation settings">
          <p className="font-medium">{conflicts.length === 1 ? "1 saved mapping conflicts with the organisation settings and is" : `${conflicts.length} saved mappings conflict with the organisation settings and are`} NOT applied to any metric</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">{conflicts.map((c) => <li key={`${c.kind}:${c.value}`}><span className="font-medium">{KIND_META.find((k) => k.kind === c.kind)?.label ?? c.kind}: {c.value}</span>. {c.message}</li>)}</ul>
        </div>
      )}
      {seenRestricted && <p role="status" className="rounded-lg bg-slate-50 p-3 text-sm text-slate-600">Suggestions from Jira are shown to viewers with full visibility only, because they list names across all projects.</p>}
      {seen.truncated && <p className="text-xs text-slate-500">Suggestion lists are limited to the 200 most used names.</p>}
      {!canConfigure && <p role="status" className="text-sm text-slate-600">You can view the mappings. Changing them needs the configure permission.</p>}
      <div className="grid gap-3 lg:grid-cols-2">
        {KIND_META.map((k) => <KindEditor key={k.kind} kind={k.kind} label={k.label} help={k.help} values={mappings[k.kind] ?? []} seen={seen} canConfigure={canConfigure} write={write} source={mappingSources?.[k.kind]} />)}
      </div>
    </section>
  );
}
