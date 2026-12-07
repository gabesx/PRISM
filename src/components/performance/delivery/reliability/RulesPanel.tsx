"use client";

import { useState } from "react";
import { api, BTN, BTN_PRIMARY, CARD, SELECT, type RuleRow } from "./shared";

// The rule catalogue: every rule is OFF by default; thresholds, severity, sample size and the exact formula are shown.
type Draft = { enabled: boolean; threshold: string; severity: "warning" | "critical"; minSample: string; windowDays: string; ageDays: string; consecutiveFailures: string };
const toDraft = (r: RuleRow): Draft => ({ enabled: r.config.enabled, threshold: String(r.config.threshold), severity: r.config.severity, minSample: String(r.config.minSample), windowDays: String(r.config.windowDays ?? ""), ageDays: String(r.config.ageDays ?? ""), consecutiveFailures: String(r.config.consecutiveFailures ?? "") });
const INPUT = "mt-0.5 block w-24 rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500";
const unit = (u: string) => (u === "hours" ? "hours" : u === "percent" ? "%" : "count");

/** The request body for one rule from the editor's draft; only settings the rule has are sent. */
export function draftToConfig(rule: RuleRow, d: Draft): Record<string, unknown> {
  const c: Record<string, unknown> = { enabled: d.enabled, threshold: Number(d.threshold), severity: d.severity, minSample: Number(d.minSample) };
  if (rule.usesWindowDays) c.windowDays = Number(d.windowDays);
  if (rule.usesAgeDays) c.ageDays = Number(d.ageDays);
  if (rule.usesConsecutive) c.consecutiveFailures = Number(d.consecutiveFailures);
  return c;
}

function Editor({ rule, onSaved }: { rule: RuleRow; onSaved: () => void }) {
  const [d, setD] = useState<Draft>(() => toDraft(rule));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function save() {
    setBusy(true); setMsg(null);
    const r = await api<unknown>("/api/performance/delivery/reliability/rules", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rules: { [rule.id]: draftToConfig(rule, d) } }) });
    setBusy(false);
    if (r.ok) { setMsg({ ok: true, text: "Saved." }); onSaved(); } else setMsg({ ok: false, text: r.message });
  }
  const num = (label: string, key: keyof Draft, step: number | "any" = 1) => (
    <label className="text-xs text-slate-500">{label}<input type="number" min={0} step={step} className={INPUT} value={d[key] as string} onChange={(e) => setD({ ...d, [key]: e.target.value })} required /></label>
  );
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="mt-3 flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
      <label className="flex items-center gap-2 text-slate-700"><input type="checkbox" checked={d.enabled} onChange={(e) => setD({ ...d, enabled: e.target.checked })} className="h-4 w-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500" />Rule is on</label>
      {num(`Threshold (${unit(rule.unit)})`, "threshold", "any")}
      <label className="text-xs text-slate-500">Severity<select className={`${SELECT} mt-0.5 block`} value={d.severity} onChange={(e) => setD({ ...d, severity: e.target.value === "critical" ? "critical" : "warning" })}><option value="warning">Warning</option><option value="critical">Critical</option></select></label>
      {num("Minimum sample", "minSample")}
      {rule.usesWindowDays && num("Window (days)", "windowDays")}
      {rule.usesAgeDays && num("Age (days)", "ageDays")}
      {rule.usesConsecutive && num("Consecutive failures", "consecutiveFailures")}
      <button type="submit" disabled={busy} className={BTN_PRIMARY}>{busy ? "Saving…" : "Save rule"}</button>
      <span role="status" aria-live="polite" className={`text-xs ${msg && !msg.ok ? "text-red-700" : "text-slate-600"}`}>{msg?.text}</span>
    </form>
  );
}

export default function RulesPanel({ rules, canConfigure, onSaved }: { rules: RuleRow[]; canConfigure: boolean; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const on = rules.filter((r) => r.config.enabled).length;
  return (
    <section className={`${CARD} space-y-3`} aria-labelledby="rules-h">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="rules-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Rules ({on} of {rules.length} switched on)</h2>
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={BTN}>{open ? "Hide rules" : "Show rules"}</button>
      </div>
      <p className="text-sm text-slate-600">Every rule is <strong>off by default</strong>. Switching a rule on only matters when someone runs an evaluation; nothing runs on a schedule and no notification is sent. Recommendations are prompts to investigate, never conclusions about a cause.</p>
      {open && (
        <ul className="divide-y divide-slate-100">
          {rules.map((r) => (
            <li key={r.id} className="py-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-slate-900">{r.title}</span>
                <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${r.config.enabled ? "border-blue-200 bg-blue-50 text-blue-800" : "border-slate-300 bg-slate-100 text-slate-600"}`}>{r.config.enabled ? "On" : "Off"}</span>
                <span className="text-xs text-slate-500">Limit {r.config.threshold} ({unit(r.unit)}) · severity {r.config.severity} · minimum sample {r.config.minSample}{r.config.windowDays !== undefined ? ` · window ${r.config.windowDays} days` : ""}{r.config.ageDays !== undefined ? ` · age ${r.config.ageDays} days` : ""}{r.config.consecutiveFailures !== undefined ? ` · ${r.config.consecutiveFailures} consecutive failures` : ""}</span>
              </div>
              <p className="mt-1 text-xs text-slate-600">{r.description}</p>
              <dl className="mt-2 grid gap-1 text-xs text-slate-600 sm:grid-cols-[8rem_1fr]">
                <dt className="font-medium text-slate-500">Formula</dt><dd>{r.formula}</dd>
                <dt className="font-medium text-slate-500">Evidence required</dt><dd>{r.requires}</dd>
                <dt className="font-medium text-slate-500">Interpretation</dt><dd>{r.interpretation}</dd>
                <dt className="font-medium text-slate-500">Limitation</dt><dd>{r.limitation}</dd>
              </dl>
              {canConfigure && <Editor key={JSON.stringify(r.config)} rule={r} onSaved={onSaved} />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
