"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { PRIORITY_KEYS, SEVERITY_KEYS, MULTIPLIER_BOUNDS, type JiraProjectRef } from "@/lib/performance/bugBudget";
import {
  addFetchedProjects, defaultMultipliersForm, fetchProjects, loadConfig, multipliersDirty, multipliersFromConfig, projectsDirty, projectsFromConfig,
  saveMultipliers, saveProjects, validateMultipliersForm, validateProjectsForm, type ConfigShape, type MultipliersForm, type ProjectsForm,
} from "./bugBudgetForm";

const INPUT = "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
const BTN = "rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50";
const BTN_PRIMARY = "rounded-md border border-blue-700 bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50";
const LINK_BTN = "text-sm text-slate-500 hover:text-red-700";
const EMPTY_PROJECTS: ProjectsForm = { budgets: [], mappings: [] };

type Alert = { kind: "success" | "error" | "info"; text: string };
const ALERT_STYLE: Record<Alert["kind"], string> = {
  success: "border-green-200 bg-green-50 text-green-800",
  error: "border-red-200 bg-red-50 text-red-700",
  info: "border-blue-200 bg-blue-50 text-blue-800",
};

function Section({ id, title, subtitle, children }: { id: string; title: string; subtitle: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <section id={id} className="rounded-xl border border-slate-200 bg-white">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-3 px-5 py-3 text-left">
        <span aria-hidden className="text-slate-500">{open ? "▾" : "▸"}</span>
        <span>
          <span className="block text-sm font-semibold text-slate-900">{title}</span>
          <span className="block text-xs text-slate-500">{subtitle}</span>
        </span>
      </button>
      {open && <div className="border-t border-slate-200 p-5">{children}</div>}
    </section>
  );
}

function AlertBox({ alert, onClose }: { alert: Alert | null; onClose: () => void }) {
  if (!alert) return null;
  return (
    <div role={alert.kind === "error" ? "alert" : "status"} className={`mb-4 flex items-start justify-between gap-3 rounded-md border p-3 text-sm ${ALERT_STYLE[alert.kind]}`}>
      <span className="whitespace-pre-line">{alert.text}</span>
      <button type="button" aria-label="Dismiss" onClick={onClose} className="text-lg leading-none">×</button>
    </div>
  );
}

/** "Bug Budget" settings: Project Budget & Mapping, and Bug Cost Multiplier Settings. Ported from Momus Settings > Atlassian > Bug Budget. */
export type BugBudgetSettingsProps = {
  /** Server-rendered (or test) seed: starts ready, or in the error state, without the loading request. */
  initial?: { config?: ConfigShape; error?: string };
};

export default function BugBudgetSettings({ initial }: BugBudgetSettingsProps) {
  const seedProjects = initial?.config ? projectsFromConfig(initial.config) : EMPTY_PROJECTS;
  const seedMult = initial?.config ? multipliersFromConfig(initial.config) : {};
  const [state, setState] = useState<"loading" | "error" | "ready">(initial?.config ? "ready" : initial?.error ? "error" : "loading");
  const [loadError, setLoadError] = useState(initial?.error ?? "");
  const [configured, setConfigured] = useState(initial?.config?.configured ?? { projects: false, multipliers: false });
  const [savedProjects, setSavedProjects] = useState<ProjectsForm>(seedProjects);
  const [projects, setProjects] = useState<ProjectsForm>(seedProjects);
  const [savedMult, setSavedMult] = useState<MultipliersForm>(seedMult);
  const [mult, setMult] = useState<MultipliersForm>(seedMult);
  const [busy, setBusy] = useState<null | "projects" | "mult" | "fetch">(null);
  const [projAlert, setProjAlert] = useState<Alert | null>(null);
  const [multAlert, setMultAlert] = useState<Alert | null>(null);
  const [fetched, setFetched] = useState<JiraProjectRef[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");

  type Loaded = Awaited<ReturnType<typeof loadConfig>>;
  const apply = useCallback((r: Loaded) => {
    if (!r.ok) {
      setLoadError(r.message);
      setState("error");
      return;
    }
    const p = projectsFromConfig(r.config);
    const m = multipliersFromConfig(r.config);
    setConfigured(r.config.configured);
    setSavedProjects(p);
    setProjects(p);
    setSavedMult(m);
    setMult(m);
    setState("ready");
  }, []);
  // The state starts as "loading", so the first load only sets state once the request has answered.
  useEffect(() => {
    if (initial) return; // seeded: no request
    let cancelled = false;
    void loadConfig().then((r) => {
      if (!cancelled) apply(r);
    });
    return () => {
      cancelled = true;
    };
  }, [apply, initial]);
  const retry = () => {
    setState("loading");
    void loadConfig().then(apply);
  };

  const projDirty = useMemo(() => projectsDirty(savedProjects, projects), [savedProjects, projects]);
  const multDirty = useMemo(() => multipliersDirty(savedMult, mult), [savedMult, mult]);
  const dirty = projDirty || multDirty;
  const projCheck = useMemo(() => validateProjectsForm(projects), [projects]);
  const multError = useMemo(() => validateMultipliersForm(mult), [mult]);

  // Leaving or reloading the page with unsaved edits asks first.
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  async function onSaveProjects() {
    setProjAlert(null);
    if (projCheck.errors.length > 0) return setProjAlert({ kind: "error", text: projCheck.errors.join("\n") });
    setBusy("projects");
    const r = await saveProjects(projects);
    setBusy(null);
    if (!r.ok) return setProjAlert({ kind: "error", text: r.errors.length > 0 ? r.errors.join("\n") : r.message });
    setSavedProjects(projects);
    setConfigured((c) => ({ ...c, projects: true }));
    setProjAlert({ kind: "success", text: ["Project settings saved.", ...r.warnings].join("\n") });
  }

  async function onSaveMult() {
    setMultAlert(null);
    if (multError) return setMultAlert({ kind: "error", text: multError });
    setBusy("mult");
    const r = await saveMultipliers(mult);
    setBusy(null);
    if (!r.ok) return setMultAlert({ kind: "error", text: r.message });
    setSavedMult(mult);
    setConfigured((c) => ({ ...c, multipliers: true }));
    setMultAlert({ kind: "success", text: "Multipliers saved." });
  }

  async function onFetch() {
    setProjAlert(null);
    setBusy("fetch");
    const r = await fetchProjects();
    setBusy(null);
    if (!r.ok) return setProjAlert({ kind: "error", text: r.message });
    setFetched(r.projects);
    setSelected(new Set());
    if (r.warning) setProjAlert({ kind: "info", text: r.warning });
  }

  function onAddSelected() {
    if (!fetched || selected.size === 0) return setProjAlert({ kind: "info", text: "Select at least one project to add." });
    const { form, added } = addFetchedProjects(projects, selected, fetched);
    setProjects(form);
    setSelected(new Set());
    setProjAlert({ kind: "success", text: added ? `Added ${added} project${added === 1 ? "" : "s"}. Click Save Changes to keep them.` : "The selected projects were already present." });
  }

  if (state === "loading") {
    return (
      <div aria-busy="true" aria-label="Loading Bug Budget settings" className="space-y-3">
        <div className="h-24 animate-pulse rounded-xl bg-slate-100" />
        <div className="h-24 animate-pulse rounded-xl bg-slate-100" />
      </div>
    );
  }
  if (state === "error") {
    return (
      <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
        <p>{loadError}</p>
        <button type="button" className={`${BTN} mt-2`} onClick={retry}>
          Try again
        </button>
      </div>
    );
  }

  const shown = (fetched ?? []).filter((p) => `${p.key} ${p.name}`.toLowerCase().includes(filter.trim().toLowerCase()));
  const noProjects = projects.budgets.length === 0 && projects.mappings.length === 0;

  return (
    <div className="space-y-4" id="bug-budget">
      <h2 className="text-xs font-bold uppercase tracking-wide text-slate-500">Bug budget</h2>
      {dirty && (
        <div role="status" className="rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-slate-800">
          You have unsaved changes{projDirty && multDirty ? " in both sections" : projDirty ? " in Project Budget & Mapping" : " in Bug Cost Multiplier Settings"}. They are lost if you leave this page.
        </div>
      )}

      <Section id="bug-budget-projects" title="Project Budget & Mapping" subtitle="Team budgets and Jira project display names">
        <div className="mb-4 flex items-start justify-between gap-3">
          <p className="text-sm text-slate-600">Map Jira project keys to team (display) names and set a budget for each team. A Jira project maps to one team name; several projects can share one.</p>
          <button type="button" className={BTN} onClick={onFetch} disabled={busy !== null}>
            {busy === "fetch" ? "Fetching…" : "Fetch from Jira"}
          </button>
        </div>
        <AlertBox alert={projAlert} onClose={() => setProjAlert(null)} />

        {fetched && (
          <div className="mb-4 rounded-md border border-slate-200 p-3" aria-label="Jira projects">
            <div className="mb-2 flex items-center gap-2">
              <input className={INPUT} placeholder="Filter projects" aria-label="Filter projects" value={filter} onChange={(e) => setFilter(e.target.value)} />
              <button type="button" className={BTN} onClick={onAddSelected}>Add selected</button>
              <button type="button" className={BTN} onClick={() => setFetched(null)}>Close</button>
            </div>
            <ul className="max-h-48 divide-y divide-slate-100 overflow-y-auto text-sm">
              {shown.length === 0 && <li className="py-2 text-slate-500">No projects match.</li>}
              {shown.map((p) => (
                <li key={p.key}>
                  <label className="flex items-center gap-2 py-1.5">
                    <input
                      type="checkbox"
                      checked={selected.has(p.key)}
                      onChange={(e) => setSelected((s) => { const n = new Set(s); if (e.target.checked) n.add(p.key); else n.delete(p.key); return n; })}
                    />
                    <span className="font-semibold">{p.key}</span>
                    <span className="text-slate-600">{p.name}</span>
                  </label>
                </li>
              ))}
            </ul>
          </div>
        )}

        {noProjects && !configured.projects && (
          <p className="mb-4 rounded-md border border-dashed border-slate-300 p-4 text-sm text-slate-600">
            Nothing is configured yet. Use <strong>Fetch from Jira</strong> to add projects, or add a budget and a mapping by hand. Until a team has a budget, the default of 100 applies.
          </p>
        )}

        <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
          <div>
            <h3 className="mb-2 text-base font-semibold text-slate-900">Project / Squad Budgets</h3>
            <div className="space-y-2">
              {projects.budgets.map((b, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input className={INPUT} aria-label={`Budget ${i + 1} name`} value={b.name} onChange={(e) => setProjects((p) => ({ ...p, budgets: p.budgets.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) }))} />
                  <input className={`${INPUT} max-w-28`} type="number" min={0} aria-label={`Budget ${i + 1} amount`} value={b.amount} onChange={(e) => setProjects((p) => ({ ...p, budgets: p.budgets.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)) }))} />
                  <button type="button" className={LINK_BTN} onClick={() => setProjects((p) => ({ ...p, budgets: p.budgets.filter((_, j) => j !== i) }))}>Remove</button>
                </div>
              ))}
              <button type="button" className={BTN} onClick={() => setProjects((p) => ({ ...p, budgets: [...p.budgets, { name: "", amount: "100" }] }))}>+ Add Budget</button>
            </div>
          </div>
          <div>
            <h3 className="mb-2 text-base font-semibold text-slate-900">Project Name Mappings</h3>
            <div className="space-y-2">
              {projects.mappings.map((m, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input className={`${INPUT} max-w-36`} placeholder="Jira key" aria-label={`Mapping ${i + 1} Jira key`} value={m.jira} onChange={(e) => setProjects((p) => ({ ...p, mappings: p.mappings.map((x, j) => (j === i ? { ...x, jira: e.target.value } : x)) }))} />
                  <input className={INPUT} placeholder="Display name" aria-label={`Mapping ${i + 1} display name`} value={m.display} onChange={(e) => setProjects((p) => ({ ...p, mappings: p.mappings.map((x, j) => (j === i ? { ...x, display: e.target.value } : x)) }))} />
                  <button type="button" className={LINK_BTN} onClick={() => setProjects((p) => ({ ...p, mappings: p.mappings.filter((_, j) => j !== i) }))}>Remove</button>
                </div>
              ))}
              <button type="button" className={BTN} onClick={() => setProjects((p) => ({ ...p, mappings: [...p.mappings, { jira: "", display: "" }] }))}>+ Add Mapping</button>
            </div>
          </div>
        </div>

        {projCheck.errors.length > 0 && (
          <ul role="alert" className="mt-4 list-disc space-y-0.5 pl-5 text-xs text-red-700">
            {projCheck.errors.map((e) => <li key={e}>{e}</li>)}
          </ul>
        )}
        {projCheck.errors.length === 0 && projCheck.warnings.length > 0 && (
          <ul className="mt-4 list-disc space-y-0.5 pl-5 text-xs text-amber-800">
            {projCheck.warnings.map((w) => <li key={w}>{w}</li>)}
          </ul>
        )}

        <div className="mt-5 flex gap-2">
          <button type="button" className={BTN_PRIMARY} onClick={onSaveProjects} disabled={busy !== null || !projDirty}>{busy === "projects" ? "Saving…" : "Save Changes"}</button>
          <button type="button" className={BTN} onClick={() => { setProjects(savedProjects); setProjAlert(null); }} disabled={busy !== null || !projDirty}>Cancel</button>
        </div>
      </Section>

      <Section id="bug-budget-multipliers" title="Bug Cost Multiplier Settings" subtitle="Priority and severity cost weights">
        <p className="mb-4 text-sm text-slate-600">Cost multipliers for bug budget calculations: an issue costs its priority weight × its severity weight (unknown or missing counts as 1). Each weight is between {MULTIPLIER_BOUNDS.min} and {MULTIPLIER_BOUNDS.max}. {!configured.multipliers && "Nothing is saved yet: these are the defaults."}</p>
        <AlertBox alert={multAlert} onClose={() => setMultAlert(null)} />
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
          {([["Priority", "priority", PRIORITY_KEYS], ["Severity", "severity", SEVERITY_KEYS]] as const).map(([title, prefix, keys]) => (
            <div key={prefix}>
              <h3 className="mb-2 text-base font-semibold text-slate-900">{title}</h3>
              <div className="space-y-3">
                {keys.map((k) => (
                  <div key={k}>
                    <label className="mb-1 block text-sm font-semibold capitalize text-slate-700" htmlFor={`bb-${prefix}-${k}`}>{k}</label>
                    <input id={`bb-${prefix}-${k}`} className={INPUT} type="number" step={0.1} min={MULTIPLIER_BOUNDS.min} max={MULTIPLIER_BOUNDS.max} value={mult[`${prefix}_${k}`] ?? ""} onChange={(e) => setMult((m) => ({ ...m, [`${prefix}_${k}`]: e.target.value }))} />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        {multError && <p role="alert" className="mt-4 text-xs text-red-700">{multError}</p>}
        <div className="mt-5 flex gap-2">
          <button type="button" className={BTN} onClick={() => setMult(defaultMultipliersForm())} disabled={busy !== null}>Reset to Defaults</button>
          <button type="button" className={BTN_PRIMARY} onClick={onSaveMult} disabled={busy !== null || !multDirty}>{busy === "mult" ? "Saving…" : "Save Settings"}</button>
          <button type="button" className={BTN} onClick={() => { setMult(savedMult); setMultAlert(null); }} disabled={busy !== null || !multDirty}>Cancel</button>
        </div>
      </Section>
    </div>
  );
}
