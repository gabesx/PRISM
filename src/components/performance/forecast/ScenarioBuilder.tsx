"use client";

import { useCallback, useEffect, useState } from "react";
import { MAX_OPS, parseOps, restoreScenario, type RestoredScenario, type ScenarioOp } from "@/lib/forecast/scenario";
import type { SavedScenario } from "@/lib/forecast/run";
import PeoplePicker, { type Person } from "./PeoplePicker";
import { card } from "./ResultSections";

type Saved = SavedScenario;
type OpType = ScenarioOp["type"];

const TYPE_LABEL: Record<OpType, string> = {
  person_unavailable: "Person unavailable",
  add_engineers: "Add engineers",
  allocation_change: "Change a person's allocation",
  scope_change: "Scope change (%)",
  defer_work: "Defer work (story points)",
  dependency_delay: "Dependency delay (days)",
};
const DAYS = [["1", "Mon"], ["2", "Tue"], ["3", "Wed"], ["4", "Thu"], ["5", "Fri"], ["6", "Sat"], ["7", "Sun"]] as const;

const who = (id: number, names?: Record<number, string>) => names?.[id] ?? `Person #${id}`;

export function describeOp(o: ScenarioOp, names?: Record<number, string>): string {
  switch (o.type) {
    case "person_unavailable": return `${who(o.jiraUserId, names)} unavailable ${o.startDate} to ${o.endDate}`;
    case "add_engineers": return `Add ${o.count} engineer(s), ${o.hoursPerDay} h/day, ${o.allocationPct}% allocation, weekdays ${o.workDays.map((d) => DAYS[d - 1][1]).join(" ")}`;
    case "allocation_change": return `${who(o.jiraUserId, names)} allocated ${o.allocationPct}%`;
    case "scope_change": return `Scope ${o.percent >= 0 ? "+" : ""}${o.percent}%`;
    case "defer_work": return `Defer ${o.points} story points`;
    case "dependency_delay": return `Dependency delay of ${o.days} day(s)`;
  }
}

export function targetLabel(t: SavedScenario["target"]): string {
  if (t.status !== "saved") return "target not saved";
  const x = t.target;
  return x.sprintId !== null ? `target: sprint ${x.sprintId}` : `target: ${x.start} to ${x.end}`;
}

const input = "w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sky-600";
const btn = "rounded-lg border px-3 py-1.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 disabled:cursor-not-allowed disabled:opacity-50";
const btnPlain = `${btn} border-slate-300 bg-white text-slate-700 hover:bg-slate-50`;
const btnPrimary = `${btn} border-slate-800 bg-slate-800 text-white hover:bg-slate-700`;

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block text-xs font-medium text-slate-600">
      {label}
      <div className="mt-1">{children}</div>
      {hint && <span className="mt-0.5 block font-normal text-slate-500">{hint}</span>}
    </label>
  );
}

export type Carry = { names: Record<number, string>; msg: string | null };
type Props = {
  squad: string;
  ops: ScenarioOp[];
  setOps: (ops: ScenarioOp[]) => void;
  canSave: boolean;
  targetForSave: Record<string, unknown>;
  /** A saved scenario was loaded: the page applies its operations and, when it has one, its target. */
  onRestore: (r: RestoredScenario, carry: Carry) => void;
  /** State that must survive the builder being remounted when a restored target changes the page. */
  initial: Carry;
  running: boolean;
  runError: string | null;
  hasResult: boolean;
  onRun: () => void;
  onReset: () => void;
};

export default function ScenarioBuilder({ squad, ops, setOps, canSave, targetForSave, onRestore, initial, running, runError, hasResult, onRun, onReset }: Props) {
  const [type, setType] = useState<OpType>("scope_change");
  const [f, setF] = useState<Record<string, string>>({});
  const [days, setDays] = useState<string[]>(["1", "2", "3", "4", "5"]);
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ squad: string; items: Saved[] } | null>(null);
  const [savedError, setSavedError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [saveMsg, setSaveMsg] = useState<string | null>(initial.msg);
  const [nonce, setNonce] = useState(0);
  const [person, setPerson] = useState<Person | null>(null);
  const [pickerKey, setPickerKey] = useState(0);
  const [names, setNames] = useState<Record<number, string>>(initial.names);
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/performance/forecast/scenarios?squad=${encodeURIComponent(squad)}`, { cache: "no-store" })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok || body.success === false) { setSavedError(body.message ?? "Could not load saved scenarios."); setSaved({ squad, items: [] }); }
        else { setSavedError(null); setSaved({ squad, items: (body.scenarios ?? []) as Saved[] }); }
      })
      .catch(() => { if (!cancelled) { setSavedError("Network error loading saved scenarios."); setSaved({ squad, items: [] }); } });
    return () => { cancelled = true; };
  }, [squad, nonce]);
  const savedItems = saved?.squad === squad ? saved.items : null;

  const n = (k: string) => (f[k] === undefined || f[k].trim() === "" ? undefined : Number(f[k]));
  const add = () => {
    const raw: Record<string, unknown> =
      type === "person_unavailable" ? { type, jiraUserId: person?.id, startDate: f.start, endDate: f.end }
      : type === "add_engineers" ? { type, count: n("count"), hoursPerDay: n("hpd"), workDays: days.map(Number), allocationPct: n("alloc"), holidayRegion: f.region || null }
      : type === "allocation_change" ? { type, jiraUserId: person?.id, allocationPct: n("alloc") }
      : type === "scope_change" ? { type, percent: n("percent") }
      : type === "defer_work" ? { type, points: n("points") }
      : { type, days: n("delay") };
    if (ops.length >= MAX_OPS) { setFormError(`At most ${MAX_OPS} changes per scenario.`); return; }
    const parsed = parseOps([raw]);
    if (!parsed.ok) { setFormError(parsed.message); return; }
    setFormError(null);
    if (person) setNames((p) => ({ ...p, [person.id]: person.name }));
    setPerson(null);
    setPickerKey((k) => k + 1);
    setOps([...ops, ...parsed.ops]);
  };

  const save = useCallback(async () => {
    setSaveMsg(null);
    try {
      const res = await fetch("/api/performance/forecast/scenarios", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ squad, name: name.trim(), target: targetForSave, ops }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.success === false) setSaveMsg(body.message ?? "Could not save the scenario.");
      else { setSaveMsg("Scenario saved. Only its list of changes is stored."); setName(""); setNonce((x) => x + 1); }
    } catch { setSaveMsg("Network error. The scenario was not saved."); }
  }, [squad, name, targetForSave, ops]);

  const remove = async (s: Saved) => {
    if (!window.confirm(`Delete the saved scenario "${s.name}"?`)) return;
    try {
      const res = await fetch(`/api/performance/forecast/scenarios?id=${s.id}`, { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      setSaveMsg(!res.ok || body.success === false ? (body.message ?? "Could not delete the scenario.") : "Scenario deleted.");
      setNonce((x) => x + 1);
    } catch { setSaveMsg("Network error. The scenario was not deleted."); }
  };

  const load = (s: Saved) => {
    const r = restoreScenario(s);
    if (!r.ok) { setSaveMsg(r.message); return; }
    const msg = r.restored.target ? `Loaded "${s.name}" with its saved target. Choose Run scenario to see its result.` : `Loaded "${s.name}". It has no saved target, so the current target was kept. Choose Run scenario to see its result.`;
    const nm = { ...names, ...(s.people ?? {}) };
    setNames(nm);
    setSaveMsg(msg);
    onRestore(r.restored, { names: nm, msg });
  };

  return (
    <section className={card} aria-labelledby="fc-sim">
      <h2 id="fc-sim" className="text-sm font-semibold text-slate-900">What-if simulator</h2>
      <p className="mt-1 text-sm text-slate-600">Scenarios change nothing in your planning records. They are calculated on copies and every result is hypothetical.</p>

      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Change"><select className={input} value={type} onChange={(e) => { setType(e.target.value as OpType); setFormError(null); }}>{(Object.keys(TYPE_LABEL) as OpType[]).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}</select></Field>
        {(type === "person_unavailable" || type === "allocation_change") && <PeoplePicker key={`${pickerKey}-${squad}`} label="Person" squad={squad} value={person} onChange={setPerson} hint="Type a name, then choose from the list." />}
        {type === "person_unavailable" && <><Field label="From"><input type="date" className={input} value={f.start ?? ""} onChange={(e) => set("start", e.target.value)} /></Field><Field label="To"><input type="date" className={input} value={f.end ?? ""} onChange={(e) => set("end", e.target.value)} /></Field></>}
        {type === "add_engineers" && (
          <>
            <Field label="Engineers (1 to 20)"><input className={input} inputMode="numeric" value={f.count ?? ""} onChange={(e) => set("count", e.target.value)} /></Field>
            <Field label="Hours per day"><input className={input} inputMode="decimal" value={f.hpd ?? ""} onChange={(e) => set("hpd", e.target.value)} /></Field>
            <Field label="Allocation to this squad (%)"><input className={input} inputMode="numeric" value={f.alloc ?? ""} onChange={(e) => set("alloc", e.target.value)} /></Field>
            <Field label="Holiday region (optional)"><input className={input} value={f.region ?? ""} onChange={(e) => set("region", e.target.value)} placeholder="e.g. GB" /></Field>
            <fieldset className="sm:col-span-2">
              <legend className="text-xs font-medium text-slate-600">Working weekdays</legend>
              <div className="mt-1 flex flex-wrap gap-2">
                {DAYS.map(([v, l]) => <label key={v} className="flex items-center gap-1 text-sm text-slate-700"><input type="checkbox" checked={days.includes(v)} onChange={(e) => setDays((p) => (e.target.checked ? [...p, v] : p.filter((x) => x !== v)))} />{l}</label>)}
              </div>
            </fieldset>
          </>
        )}
        {type === "allocation_change" && <Field label="New allocation (%)"><input className={input} inputMode="numeric" value={f.alloc ?? ""} onChange={(e) => set("alloc", e.target.value)} /></Field>}
        {type === "scope_change" && <Field label="Scope change (%, -100 to 500)"><input className={input} inputMode="decimal" value={f.percent ?? ""} onChange={(e) => set("percent", e.target.value)} /></Field>}
        {type === "defer_work" && <Field label="Story points to defer"><input className={input} inputMode="decimal" value={f.points ?? ""} onChange={(e) => set("points", e.target.value)} /></Field>}
        {type === "dependency_delay" && <Field label="Delay (days, 1 to 90)"><input className={input} inputMode="numeric" value={f.delay ?? ""} onChange={(e) => set("delay", e.target.value)} /></Field>}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className={btnPlain} onClick={add} disabled={ops.length >= MAX_OPS}>Add change</button>
        <span className="text-xs text-slate-500">{ops.length} of {MAX_OPS} changes</span>
      </div>
      <p role="alert" className={formError ? "mt-2 rounded-lg bg-red-50 p-2 text-sm text-red-700" : "sr-only"}>{formError}</p>

      {ops.length > 0 && (
        <ol className="mt-3 space-y-1" aria-label="Changes in this scenario">
          {ops.map((o, i) => (
            <li key={`${i}-${o.type}`} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm text-slate-800">
              <span>{i + 1}. {describeOp(o, names)} <span className="text-xs text-slate-500">(hypothetical)</span></span>
              <button type="button" className="text-xs font-medium text-red-700 underline focus-visible:outline-2 focus-visible:outline-sky-600" onClick={() => setOps(ops.filter((_, j) => j !== i))}>Remove<span className="sr-only"> change {i + 1}</span></button>
            </li>
          ))}
        </ol>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className={btnPrimary} onClick={onRun} disabled={running || ops.length === 0}>{running ? "Running…" : "Run scenario"}</button>
        <button type="button" className={btnPlain} onClick={() => { onReset(); setFormError(null); setSaveMsg(null); }} disabled={ops.length === 0 && !hasResult}>Reset to baseline</button>
      </div>
      <p role="alert" className={runError ? "mt-2 rounded-lg bg-red-50 p-2 text-sm text-red-700" : "sr-only"}>{runError}</p>

      <div className="mt-4 border-t border-slate-100 pt-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Saved scenarios</h3>
        {canSave && (
          <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <Field label="Scenario name"><input className={input} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <button type="submit" className={btnPlain} disabled={!name.trim() || ops.length === 0}>Save scenario</button>
            <span className="text-xs text-slate-500">Saves only the list of changes, never a planning record.</span>
          </form>
        )}
        <p aria-live="polite" className={saveMsg ? "mt-2 text-sm text-slate-700" : "sr-only"}>{saveMsg}</p>
        {savedError && <p role="alert" className="mt-2 text-sm text-red-700">{savedError}</p>}
        {savedItems === null ? <p className="mt-2 text-sm text-slate-500" role="status">Loading saved scenarios…</p> : savedItems.length === 0 ? <p className="mt-2 text-sm text-slate-500">No saved scenarios for this squad.</p> : (
          <ul className="mt-2 divide-y divide-slate-100">
            {savedItems.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-sm">
                <span><span className="font-medium text-slate-900">{s.name}</span> <span className="text-xs text-slate-500">{s.ops.length} change(s); {targetLabel(s.target)}</span></span>
                <span className="flex gap-2">
                  <button type="button" className={btnPlain} onClick={() => load(s)}>Load<span className="sr-only"> {s.name}</span></button>
                  {canSave && <button type="button" className={`${btn} border-red-200 bg-white text-red-700 hover:bg-red-50`} onClick={() => void remove(s)}>Delete<span className="sr-only"> {s.name}</span></button>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
