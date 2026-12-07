"use client";

import { useState } from "react";
import { api, BTN, BTN_PRIMARY, CARD, fmtNum, SELECT, unitLabel, type RuleRow, type Unsupported } from "./shared";

type Draft = { enabled: boolean; threshold: string; severity: "warning" | "critical"; minSample: string; ageDays: string };
const toDraft = (r: RuleRow): Draft => ({ enabled: r.config.enabled, threshold: String(r.config.threshold), severity: r.config.severity, minSample: String(r.config.minSample), ageDays: String(r.config.ageDays ?? "") });
const INPUT = "w-24 rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500";

function RuleEditor({ rule, onSaved }: { rule: RuleRow; onSaved: () => void }) {
  const [d, setD] = useState<Draft>(() => toDraft(rule));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const id = `cfg-${rule.id}`;

  async function save() {
    setBusy(true);
    setMsg(null);
    const cfg: Record<string, unknown> = { enabled: d.enabled, threshold: Number(d.threshold), severity: d.severity, minSample: Number(d.minSample) };
    if (rule.usesAgeDays) cfg.ageDays = Number(d.ageDays);
    const r = await api<unknown>("/api/performance/risks/config", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rules: { [rule.id]: cfg } }) });
    setBusy(false);
    if (r.ok) {
      setMsg({ ok: true, text: "Saved." });
      onSaved();
    } else setMsg({ ok: false, text: r.message });
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      className="mt-3 flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm"
    >
      <label className="flex items-center gap-2 text-slate-700">
        <input type="checkbox" checked={d.enabled} onChange={(e) => setD({ ...d, enabled: e.target.checked })} className="h-4 w-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500" />
        Rule is on
      </label>
      <label className="text-xs text-slate-500">
        Threshold ({unitLabel(rule.unit)})
        <input id={`${id}-t`} type="number" step="any" min={0} className={`${INPUT} mt-0.5 block`} value={d.threshold} onChange={(e) => setD({ ...d, threshold: e.target.value })} required />
      </label>
      <label className="text-xs text-slate-500">
        Severity
        <select className={`${SELECT} mt-0.5 block`} value={d.severity} onChange={(e) => setD({ ...d, severity: e.target.value === "critical" ? "critical" : "warning" })}>
          <option value="warning">Warning</option>
          <option value="critical">Critical</option>
        </select>
      </label>
      <label className="text-xs text-slate-500">
        Minimum sample
        <input type="number" step={1} min={1} className={`${INPUT} mt-0.5 block`} value={d.minSample} onChange={(e) => setD({ ...d, minSample: e.target.value })} required />
      </label>
      {rule.usesAgeDays && (
        <label className="text-xs text-slate-500">
          Age (days since creation)
          <input type="number" step={1} min={1} className={`${INPUT} mt-0.5 block`} value={d.ageDays} onChange={(e) => setD({ ...d, ageDays: e.target.value })} required />
        </label>
      )}
      <button type="submit" disabled={busy} className={BTN_PRIMARY}>
        {busy ? "Saving…" : "Save rule"}
      </button>
      <span role="status" aria-live="polite" className={`text-xs ${msg && !msg.ok ? "text-red-700" : "text-slate-600"}`}>
        {msg?.text}
      </span>
    </form>
  );
}

export default function RulesPanel({ rules, unsupported, canConfigure, onSaved }: { rules: RuleRow[]; unsupported: Unsupported[]; canConfigure: boolean; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const on = rules.filter((r) => r.config.enabled).length;
  return (
    <section className={`${CARD} space-y-3`} aria-labelledby="rules-h">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="rules-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">
          Rules ({on} of {rules.length} switched on)
        </h2>
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={BTN}>
          {open ? "Hide rules" : "Show rules"}
        </button>
      </div>
      <p className="text-sm text-slate-600">
        Every rule is <strong>off by default</strong>. Switching a rule on only affects an evaluation when someone runs it (&ldquo;Evaluate now&rdquo;); nothing runs on a schedule and no notification is sent.
      </p>
      {open && (
        <>
          <ul className="divide-y divide-slate-100">
            {rules.map((r) => (
              <li key={r.id} className="py-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-slate-900">{r.title}</span>
                  <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${r.config.enabled ? "border-blue-200 bg-blue-50 text-blue-800" : "border-slate-300 bg-slate-100 text-slate-600"}`}>{r.config.enabled ? "On" : "Off"}</span>
                  <span className="text-xs text-slate-500">
                    Limit {fmtNum(r.config.threshold, r.unit)} ({unitLabel(r.unit)}) · severity {r.config.severity} · minimum sample {r.config.minSample}
                    {r.usesAgeDays && r.config.ageDays !== undefined ? ` · age ${r.config.ageDays} days` : ""}
                  </span>
                </div>
                <dl className="mt-2 grid gap-1 text-xs text-slate-600 sm:grid-cols-[8rem_1fr]">
                  <dt className="font-medium text-slate-500">Requires</dt>
                  <dd>{r.requires}</dd>
                  <dt className="font-medium text-slate-500">Formula</dt>
                  <dd>{r.formula}</dd>
                  <dt className="font-medium text-slate-500">Interpretation</dt>
                  <dd>{r.interpretation}</dd>
                  <dt className="font-medium text-slate-500">Limitation</dt>
                  <dd>{r.limitation}</dd>
                </dl>
                {canConfigure && <RuleEditor key={JSON.stringify(r.config)} rule={r} onSaved={onSaved} />}
              </li>
            ))}
          </ul>
          {unsupported.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Not available</h3>
              <ul className="mt-1 space-y-1 text-sm text-slate-600">
                {unsupported.map((u) => (
                  <li key={u.id}>
                    <span className="font-medium text-slate-800">{u.title}.</span> Not available: {u.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}
