"use client";

import { useEffect, useState } from "react";
import type { AlertConfig, RuleConfig, RuleDef } from "@/lib/performance/alerts/engine";

type Loaded = {
  config: AlertConfig;
  rules: RuleDef[];
  unsupported: { id: string; title: string; reason: string }[];
  can_edit: boolean;
};

const CARD = "rounded-xl border border-slate-200 bg-white p-5 shadow-sm";
const INPUT = "w-24 rounded-lg border border-slate-300 px-2 py-1 text-sm disabled:bg-slate-50 disabled:text-slate-500";
const UNIT: Record<RuleDef["unit"], string> = { pp: "percentage points", ratio: "× the expected interval", count: "", percent: "% of members" };

export default function AlertSettingsForm() {
  const [state, setState] = useState<{ status: "loading" } | { status: "error"; message: string } | { status: "ok"; data: Loaded }>({ status: "loading" });
  const [draft, setDraft] = useState<AlertConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/settings/alerts", { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok || !data.success) setState({ status: "error", message: data.message ?? "The settings could not be loaded." });
        else {
          setState({ status: "ok", data });
          setDraft(data.config);
        }
      })
      .catch(() => !cancelled && setState({ status: "error", message: "Network error. Please try again." }));
    return () => {
      cancelled = true;
    };
  }, []);

  async function save() {
    if (!draft) return;
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch("/api/settings/alerts", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(draft) });
      const data = await res.json();
      if (!res.ok || !data.success) setMessage({ ok: false, text: data.message ?? "Could not save." });
      else {
        setDraft(data.config);
        setMessage({ ok: true, text: "Saved." });
      }
    } catch {
      setMessage({ ok: false, text: "Network error. Please try again." });
    } finally {
      setSaving(false);
    }
  }

  const header = (
    <header>
      <h1 className="text-xl font-semibold text-slate-900">KPI Alerts</h1>
      <p className="mt-1 text-sm text-slate-500">Which KPI changes and data problems raise an alert, and how big a change counts. Alerts appear in the app only; nothing is sent by email or chat.</p>
    </header>
  );
  if (state.status === "loading") return <div className="space-y-4">{header}<div className={`${CARD} text-sm text-slate-500`}>Loading…</div></div>;
  if (state.status === "error") return <div className="space-y-4">{header}<div role="alert" className={`${CARD} text-sm text-red-700`}>{state.message}</div></div>;
  const { rules, unsupported, can_edit } = state.data;
  if (!draft) return null;
  const editable = can_edit && !saving;
  const patchRule = (id: string, change: Partial<RuleConfig>) => setDraft({ ...draft, rules: { ...draft.rules, [id]: { ...draft.rules[id as keyof typeof draft.rules], ...change } } });
  const num = (v: string) => (v === "" ? Number.NaN : Number(v));

  return (
    <div className="space-y-5">
      {header}
      {!can_edit && <p className={`${CARD} text-sm text-slate-600`}>You can see these rules but only an administrator can change them.</p>}

      <section className={`${CARD} space-y-3`}>
        <label className="flex items-center gap-3 text-sm font-medium text-slate-900">
          <input type="checkbox" className="h-4 w-4" disabled={!editable} checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
          Evaluate KPI alerts
        </label>
        <p className="text-xs text-slate-500">Off by default. While off, nothing is evaluated and no alert or banner is shown. Rules marked as not yet approved stay off until you turn them on.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 text-sm text-slate-700">
            <span className="block font-medium">Length of each period (days)</span>
            <input type="number" className={INPUT} disabled={!editable} value={Number.isNaN(draft.windowDays) ? "" : draft.windowDays} onChange={(e) => setDraft({ ...draft, windowDays: num(e.target.value) })} />
          </label>
          <label className="space-y-1 text-sm text-slate-700">
            <span className="block font-medium">Compared periods end this many days ago</span>
            <input type="number" className={INPUT} disabled={!editable} value={Number.isNaN(draft.lagDays) ? "" : draft.lagDays} onChange={(e) => setDraft({ ...draft, lagDays: num(e.target.value) })} />
          </label>
        </div>
        <p className="text-xs text-slate-500">
          Completion and carry-over group issues by the day they were created and read their status today, so recent periods are still maturing. On this data about three months pass before a period&apos;s completion settles, which is why the default is 90 days. A shorter delay alerts sooner but will show falls that are only age.
        </p>
      </section>

      <section className="space-y-3">
        {rules.map((def) => {
          const cfg = draft.rules[def.id];
          if (!cfg) return null;
          return (
            <div key={def.id} className={`${CARD} space-y-3`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">{def.name}</h2>
                  <p className="text-xs text-slate-500">{def.definition}</p>
                </div>
                <label className="flex items-center gap-2 text-sm text-slate-700">
                  <input type="checkbox" className="h-4 w-4" disabled={!editable} checked={cfg.enabled} onChange={(e) => patchRule(def.id, { enabled: e.target.checked })} />
                  Enabled
                </label>
              </div>
              {!def.defaults.enabled && <p className="text-xs text-amber-700">Proposed default is off: no approved threshold exists for this rule yet.</p>}
              {def.adminOnly && <p className="text-xs text-slate-500">Administrators only: it reads a figure that is administrator-only elsewhere in the app.</p>}
              <div className="flex flex-wrap items-end gap-4 text-sm text-slate-700">
                <label className="space-y-1">
                  <span className="block text-xs font-medium">{def.kind === "change" ? (def.direction === "decrease" ? "Alert when it falls by" : "Alert when it rises by") : "Alert at or above"}</span>
                  <span className="flex items-center gap-1.5">
                    <input type="number" className={INPUT} disabled={!editable} value={Number.isNaN(cfg.threshold) ? "" : cfg.threshold} onChange={(e) => patchRule(def.id, { threshold: num(e.target.value) })} />
                    <span className="text-xs text-slate-500">{UNIT[def.unit]}</span>
                  </span>
                </label>
                <label className="space-y-1">
                  <span className="block text-xs font-medium">Severity</span>
                  <select className="rounded-lg border border-slate-300 px-2 py-1 text-sm disabled:bg-slate-50" disabled={!editable} value={cfg.severity} onChange={(e) => patchRule(def.id, { severity: e.target.value as RuleConfig["severity"] })}>
                    <option value="warning">Warning</option>
                    <option value="critical">Critical</option>
                  </select>
                </label>
                {def.usesSample && (
                  <label className="space-y-1">
                    <span className="block text-xs font-medium">Minimum observations</span>
                    <input type="number" className={INPUT} disabled={!editable} value={Number.isNaN(cfg.minSample) ? "" : cfg.minSample} onChange={(e) => patchRule(def.id, { minSample: num(e.target.value) })} />
                  </label>
                )}
              </div>
            </div>
          );
        })}
      </section>

      <section className={`${CARD} space-y-1`}>
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Not available</h2>
        <ul className="space-y-1 text-sm text-slate-600">
          {unsupported.map((u) => (
            <li key={u.id}><span className="font-medium text-slate-800">{u.title}.</span> {u.reason}</li>
          ))}
        </ul>
      </section>

      {can_edit && (
        <div className="flex items-center gap-3">
          <button type="button" onClick={() => void save()} disabled={saving} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
            {saving ? "Saving…" : "Save"}
          </button>
          {message && <span role={message.ok ? "status" : "alert"} className={`text-sm ${message.ok ? "text-emerald-700" : "text-red-700"}`}>{message.text}</span>}
        </div>
      )}
    </div>
  );
}
