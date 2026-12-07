"use client";

import { useEffect, useState } from "react";
import { MESSAGES, SEVERITY_ORDER, type SummaryIssue, type SummaryProject } from "@/lib/performance/bugBudgetDomain";
import { BADGE, BADGE_BASE, apiJson, fmtNum, formatDay, type SummaryResponse } from "./bugBudgetUi";
import { BTN } from "./DashboardParts";
import { ModalDialog } from "./ModalDialog";

type Props = { kind: "bug" | "defect"; open: boolean; onClose: () => void; initialYear: string; jiraBrowseBase?: string; statusOptions?: string[] };

function yearOptions(): string[] {
  const current = new Date().getFullYear();
  const years = ["all"];
  for (let y = Math.min(current + 1, 2030); y >= 2020; y--) years.push(String(y));
  return years;
}
const jiraUrl = (base: string, key: string) => (base && key ? `${base.replace(/\/$/, "")}/${key}` : null);
const ageClass = (age: number | null | undefined) => (age == null ? BADGE.secondary : age > 30 ? BADGE.danger : age > 7 ? BADGE.warning : BADGE.secondary);
const countOf = (kind: "bug" | "defect", p: SummaryProject) => (kind === "bug" ? p.total_open_bugs ?? 0 : p.total_open_defects ?? 0);
const STATUS_BAR: Record<string, string> = { dark: "bg-slate-800", danger: "bg-red-600", warning: "bg-amber-500", success: "bg-green-600" };
const STATUS_TEXT: Record<string, string> = { dark: "text-slate-800", danger: "text-red-700", warning: "text-amber-700", success: "text-green-700" };

export function SummaryModal(props: Props) {
  // The body mounts fresh on every open, so year / excluded statuses start from the dashboard's current year each time.
  return props.open ? <SummaryBody {...props} /> : null;
}

type Result = { key: string; projects: SummaryProject[]; error: string | null; deleted: number };

function SummaryBody({ kind, onClose, initialYear, jiraBrowseBase = "", statusOptions = [] }: Props) {
  const [year, setYear] = useState(initialYear || String(new Date().getFullYear()));
  const [excluded, setExcluded] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"list" | "grid">("grid");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const requestKey = `${kind}|${year}|${excluded.join(",")}`;
  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({ year });
    for (const s of excluded) params.append("exclude_status", s);
    void apiJson<SummaryResponse>(`/api/bug-budget/open-${kind}-summary?${params.toString()}`).then((res) => {
      if (cancelled) return;
      setResult(res.success ? { key: requestKey, projects: res.projects, error: null, deleted: res.excluded_deleted ?? 0 } : { key: requestKey, projects: [], error: res.message ?? "Failed to load summary", deleted: 0 });
    });
    return () => {
      cancelled = true;
    };
  }, [kind, year, excluded, requestKey]);

  const loading = result?.key !== requestKey;
  const projects = result?.projects ?? [];
  const error = loading ? null : result?.error ?? null;
  const deletedNote = result?.deleted ?? 0;

  const title = kind === "bug" ? "Open Bug Summary" : "Open Defect Summary";
  const emptyMsg = kind === "bug" ? "No projects found" : "No open defects found";
  const needsAttention = projects.filter((p) => countOf(kind, p) > 0);
  const empty = projects.filter((p) => countOf(kind, p) === 0);
  const toggle = (s: string) => setExcluded((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));

  const q = search.trim().toLowerCase();
  const matches = (i: SummaryIssue) => !q || [i.jira_key, i.summary, i.reporter].some((v) => v?.toLowerCase().includes(q));
  const visible = needsAttention
    .map((p) => {
      const by: Record<string, SummaryIssue[]> = {};
      for (const [sev, list] of Object.entries(p.issues_by_severity)) {
        const f = list.filter(matches);
        if (f.length) by[sev] = f;
      }
      return { ...p, issues_by_severity: by };
    })
    .filter((p) => !q || Object.keys(p.issues_by_severity).length > 0);
  const attention = visible.filter((p) => p.status_color !== "success");
  const safe = visible.filter((p) => p.status_color === "success");
  const totalCost = needsAttention.reduce((n, p) => n + p.total_cost, 0);
  const expandedProject = expanded ? projects.find((p) => p.project === expanded) ?? null : null;
  const gridCols = view === "grid" ? "grid grid-cols-1 gap-4 xl:grid-cols-2" : "flex flex-col gap-4";

  const exportCsv = () => {
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = [["Project", "Team", "Key", "Severity", "Priority", "Status", "Reporter", "Summary", "Created", "Age (days)", "Cost"]];
    for (const p of projects) for (const list of Object.values(p.issues_by_severity)) for (const i of list) rows.push([p.project, p.display_name, i.jira_key, i.severity, i.priority ?? "", i.status ?? "", i.reporter ?? "", i.summary ?? "", i.created_date ?? "", String(i.age_days ?? ""), String(i.cost)]);
    const url = URL.createObjectURL(new Blob([rows.map((r) => r.map(esc).join(",")).join("\n")], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `open-${kind}-summary-${year}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <ModalDialog label={title} onClose={onClose} className="m-0 h-dvh max-h-none w-dvw max-w-none overflow-y-auto bg-slate-50 p-0">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white px-6 py-4">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-3">
              <h2 className="text-2xl font-semibold tracking-tight text-slate-900">{title}</h2>
              <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-medium text-slate-600">Budget View</span>
            </div>
            <p className="text-sm text-slate-500">Budget status by project — severity breakdown and cost exposure by active project initiative</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-500">
              Year
              <select className="bg-transparent font-semibold text-slate-900 outline-none" value={year} onChange={(e) => setYear(e.target.value)}>
                {yearOptions().map((y) => <option key={y} value={y}>{y === "all" ? "All Years" : y}</option>)}
              </select>
            </label>
            <div>
              {/* A native popover: Esc and a click outside close it (Esc closes only the popover, not the modal around it), focus returns to
                  the button, and it is not clipped by the modal's scroll area. It is placed under the button when it opens. */}
              <button type="button" popoverTarget="exclude-status" className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50">
                Exclude Status: <span className="font-semibold text-slate-900">{excluded.length > 0 ? excluded.length : "None"}</span> ▾
              </button>
              <div
                id="exclude-status"
                popover="auto"
                role="group"
                aria-label="Exclude statuses"
                className="inset-auto m-0 max-h-64 w-64 overflow-y-auto rounded-md border border-slate-200 bg-white p-3 text-slate-900 shadow-lg"
                onToggle={(e) => {
                  if ((e as unknown as ToggleEvent).newState !== "open") return;
                  const pop = e.currentTarget;
                  const r = (document.querySelector('[popovertarget="exclude-status"]') as HTMLElement | null)?.getBoundingClientRect();
                  if (!r) return;
                  pop.style.top = `${Math.round(r.bottom + 4)}px`;
                  pop.style.left = `${Math.max(8, Math.round(Math.min(r.right - pop.offsetWidth, window.innerWidth - pop.offsetWidth - 8)))}px`;
                }}
              >
                {statusOptions.length === 0 && <p className="text-sm text-slate-500">No statuses</p>}
                {statusOptions.map((s) => (
                  <label key={s} className="mb-1.5 flex items-center gap-2 text-sm"><input type="checkbox" checked={excluded.includes(s)} onChange={() => toggle(s)} />{s}</label>
                ))}
                {excluded.length > 0 && <button type="button" className={`${BTN} mt-2`} onClick={() => setExcluded([])}>Clear</button>}
              </div>
            </div>
            <div className="flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-sm" role="group" aria-label="Layout">
              {(["list", "grid"] as const).map((v) => (
                <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className={`rounded-md px-2.5 py-1 capitalize ${view === v ? "bg-white font-medium text-slate-900 shadow-sm" : "text-slate-600"}`}>{v}</button>
              ))}
            </div>
            <button type="button" className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50" onClick={exportCsv} disabled={loading || projects.length === 0}>Export CSV</button>
            <button type="button" className={BTN} onClick={onClose}>Close</button>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-[1600px] px-6 py-6">
        <section className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search ticket key, summary, or reporter…" aria-label="Search issues" className="w-full max-w-xl rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-500" />
            <p className="text-sm text-slate-500">
              Total Projects: <b className="text-slate-900">{needsAttention.length}</b> · Total Open {kind === "bug" ? "Bug" : "Defect"} Cost: <b className="text-slate-900">{fmtNum(totalCost)}</b> · Need Attention: <b className="text-amber-700">{needsAttention.filter((p) => p.status_color !== "success").length}</b>
            </p>
          </div>
          <div className="mt-4 border-t border-slate-100 pt-4">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-semibold uppercase tracking-wide text-slate-600">Budget Scoring Guide</span>
              <span className="text-slate-600">Remaining Budget Thresholds (%)</span>
            </div>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
              {GUIDE.map((g) => (
                <div key={g.range} className={`rounded-lg border p-2.5 ${g.cls}`}>
                  <div className="text-sm font-bold">{g.range}</div>
                  <div className="text-xs opacity-80">{g.label}</div>
                </div>
              ))}
            </div>
          </div>
          <p className="mt-3 text-xs text-slate-500">{MESSAGES.M20}</p>
          {deletedNote > 0 && <p className="mt-1 text-xs text-slate-500">{deletedNote} issue{deletedNote === 1 ? "" : "s"} confirmed deleted in Jira {deletedNote === 1 ? "is" : "are"} not counted.</p>}
        </section>

        {loading ? (
          <p aria-busy="true" className="mt-6 text-sm text-slate-500">Loading…</p>
        ) : error ? (
          <div role="alert" className="mt-6 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>
        ) : projects.length === 0 ? (
          <div className="py-10 text-center"><h3 className="font-semibold text-slate-800">{emptyMsg}</h3></div>
        ) : (
          <>
            {attention.length > 0 && <GroupSection dot="bg-amber-500" chip="bg-amber-100 text-amber-800" label="Need Attention" count={attention.length}><div className={gridCols}>{attention.map((p) => <ProjectPanel key={p.project} project={p} kind={kind} jiraBrowseBase={jiraBrowseBase} onExpand={() => setExpanded(p.project)} />)}</div></GroupSection>}
            {safe.length > 0 && <GroupSection dot="bg-green-500" chip="bg-green-100 text-green-800" label="Safe Projects" count={safe.length}><div className={view === "grid" ? "grid grid-cols-1 gap-4 xl:grid-cols-3" : "flex flex-col gap-4"}>{safe.map((p) => <ProjectPanel key={p.project} project={p} kind={kind} jiraBrowseBase={jiraBrowseBase} onExpand={() => setExpanded(p.project)} />)}</div></GroupSection>}
            {!q && empty.length > 0 && (
              <GroupSection dot="bg-slate-400" chip="bg-slate-100 text-slate-700" label="Empty Issue" count={empty.length}>
                <div className="flex flex-wrap gap-1.5">
                  {empty.map((p) => <span key={p.project} className={`${BADGE_BASE} ${BADGE.secondary}`} title={p.display_name}>{p.project}</span>)}
                </div>
              </GroupSection>
            )}
          </>
        )}
      </div>
      {expandedProject && <ProjectDetail project={expandedProject} kind={kind} jiraBrowseBase={jiraBrowseBase} onClose={() => setExpanded(null)} />}
    </ModalDialog>
  );
}

const GUIDE = [
  { range: "0", label: "Drop product initiative & Fix debt", cls: "border-red-200 bg-red-50 text-red-800" },
  { range: "1–14", label: "Must FIX Major Issue Immediately", cls: "border-red-200 bg-red-50 text-red-800" },
  { range: "15–24", label: "Be careful with budget", cls: "border-amber-200 bg-amber-50 text-amber-800" },
  { range: "25–50", label: "Warning", cls: "border-amber-200 bg-amber-50 text-amber-800" },
  { range: "51–85", label: "Warning", cls: "border-sky-200 bg-sky-50 text-sky-800" },
  { range: "85+", label: "Safe", cls: "border-green-200 bg-green-50 text-green-800" },
];

function GroupSection({ dot, chip, label, count, children }: { dot: string; chip: string; label: string; count: number; children: React.ReactNode }) {
  return (
    <section className="mt-8">
      <div className="mb-4 flex items-center gap-3 border-b border-slate-200 pb-3">
        <span className={`h-3 w-3 rounded-full ${dot}`} />
        <h3 className="text-lg font-semibold uppercase tracking-wide text-slate-900">{label}</h3>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${chip}`}>{count} Initiative{count === 1 ? "" : "s"}</span>
      </div>
      {children}
    </section>
  );
}

function ProjectPanel({ project, kind, jiraBrowseBase, onExpand }: { project: SummaryProject; kind: "bug" | "defect"; jiraBrowseBase: string; onExpand: () => void }) {
  const color = project.status_color || "success";
  const usage = Math.min(project.budget_usage_percent, 100);
  const sevs = [...SEVERITY_ORDER, ...Object.keys(project.issues_by_severity).filter((s) => !(SEVERITY_ORDER as readonly string[]).includes(s))].filter((s) => project.issues_by_severity[s]?.length);
  return (
    <article className="rounded-2xl border border-slate-200 bg-white" data-project={project.project}>
      <div className="p-5 pb-3">
        <div role="button" tabIndex={0} aria-label={`Show all issues for ${project.display_name}`} onClick={onExpand} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onExpand(); } }} className="-m-2 flex cursor-pointer items-start justify-between gap-2 rounded-lg p-2 hover:bg-slate-50">
          <div className="flex items-center gap-2">
            <span className={`h-2.5 w-2.5 rounded-full ${STATUS_BAR[color]}`} />
            <h4 className="font-semibold text-slate-900">{project.display_name}</h4>
            <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] text-slate-600">{project.project}</span>
          </div>
          <span className={`rounded-full border px-3 py-0.5 text-xs font-medium ${STATUS_TEXT[color]}`} title={project.status_message}>{project.status_message}</span>
        </div>
        <p className="mt-1 text-sm text-slate-600">{countOf(kind, project)} open · Cost <b>{fmtNum(project.total_cost)}</b> · Left <b>{fmtNum(project.remaining_budget)}</b></p>
      </div>
      <div className="border-t border-slate-100 bg-slate-50/60 px-5 py-3">
        <div className="flex justify-between text-xs text-slate-600"><span>Budget Spent</span><b>{fmtNum(project.total_cost)} / {fmtNum(project.budget)} budget cost ({project.budget_usage_percent}%)</b></div>
        <div className="mt-1.5 h-1.5 overflow-hidden rounded bg-slate-200" role="progressbar" aria-valuenow={Math.round(usage)} aria-valuemin={0} aria-valuemax={100}>
          <div className={`h-full rounded ${STATUS_BAR[color]}`} style={{ width: `${usage}%` }} />
        </div>
        {(!project.mapped || !project.budget_configured) && <p className="mt-1 text-xs text-amber-700">{!project.mapped ? "Not mapped to a team name" : "No budget set for this team"} · default {fmtNum(project.budget)} applies</p>}
      </div>
      <div className="space-y-4 p-5">
        {sevs.map((sev) => (
          <div key={sev}>
            <div className="mb-1 flex items-center justify-between"><h5 className="text-sm font-semibold text-slate-800">{sev}</h5><span className="rounded bg-slate-100 px-1.5 text-xs text-slate-600">{project.issues_by_severity[sev].length}</span></div>
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full min-w-[640px] text-left text-sm">
                <caption className="sr-only">{sev} {kind === "bug" ? "bugs" : "defects"} in {project.display_name}</caption>
                <thead className="bg-slate-50 text-xs text-slate-600"><tr>{["Key", "Priority", "Status", "Reporter", "Summary", "Cost", "Age"].map((h) => <th key={h} scope="col" className="px-2 py-1.5">{h}</th>)}</tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {project.issues_by_severity[sev].map((i) => {
                    const url = jiraUrl(jiraBrowseBase, i.jira_key);
                    return (
                      <tr key={i.jira_key}>
                        <td className="whitespace-nowrap px-2 py-1.5 font-mono text-xs font-semibold">{url ? <a className="text-blue-700 hover:underline" href={url} target="_blank" rel="noopener noreferrer">{i.jira_key}</a> : i.jira_key}</td>
                        <td className="px-2 py-1.5">{i.priority ?? "—"}</td>
                        <td className="px-2 py-1.5"><span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">{i.status ?? "—"}</span></td>
                        <td className="max-w-[9rem] truncate px-2 py-1.5" title={i.reporter ?? undefined}>{i.reporter ?? "—"}</td>
                        <td className="max-w-xs truncate px-2 py-1.5" title={i.summary ?? undefined}>{i.summary ?? "—"}</td>
                        <td className="px-2 py-1.5 font-semibold tabular-nums">{fmtNum(i.cost)}</td>
                        <td className="px-2 py-1.5"><span className={`${BADGE_BASE} ${ageClass(i.age_days)}`}>{i.age_days != null ? `${i.age_days}d` : "—"}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </div>
    </article>
  );
}

export function ProjectCard({ project, kind, onExpand }: { project: SummaryProject; kind: "bug" | "defect"; onExpand: () => void }) {
  const color = project.status_color || "success";
  const usage = Math.min(project.budget_usage_percent, 100);
  return (
    <article className="rounded-xl border border-slate-200 p-4" data-project={project.project}>
      <div className="flex items-start justify-between gap-2">
        <button type="button" className="text-left" onClick={onExpand}>
          <span className="block font-semibold text-slate-900 hover:underline">{project.display_name}</span>
          <span className="text-xs text-slate-500">{project.project}</span>
        </button>
        <span title={project.status_message} className={`text-lg ${STATUS_TEXT[color]}`} aria-label={project.status_message}>●</span>
      </div>
      <div className="mt-2 flex gap-4 text-sm text-slate-700">
        <span>Open <strong>{countOf(kind, project)}</strong></span>
        <span>Cost <strong>{fmtNum(project.total_cost)}</strong></span>
        <span>Left <strong>{fmtNum(project.remaining_budget)}</strong></span>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded bg-slate-100" role="progressbar" aria-valuenow={Math.round(usage)} aria-valuemin={0} aria-valuemax={100}>
        <div className={`h-full rounded ${STATUS_BAR[color]}`} style={{ width: `${usage}%` }} />
      </div>
      <p className="mt-1 text-xs text-slate-600">{fmtNum(project.total_cost)} / {fmtNum(project.budget)} budget cost ({project.budget_usage_percent}%)</p>
      {(!project.mapped || !project.budget_configured) && (
        <p className="mt-1 text-xs text-amber-700">{!project.mapped ? "Not mapped to a team name" : "No budget set for this team"} · default {fmtNum(project.budget)} applies</p>
      )}
    </article>
  );
}

const SEV_BADGE: Record<string, string> = {
  Critical: "border-red-200 bg-red-50 text-red-700",
  Major: "border-orange-200 bg-orange-50 text-orange-700",
  Minor: "border-amber-200 bg-amber-50 text-amber-700",
  Trivial: "border-slate-200 bg-slate-50 text-slate-600",
};

export function ProjectDetail({ project, kind, jiraBrowseBase, onClose }: { project: SummaryProject; kind: "bug" | "defect"; jiraBrowseBase: string; onClose: () => void }) {
  const [sevFilter, setSevFilter] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const color = project.status_color || "success";
  const usage = Math.min(project.budget_usage_percent, 100);
  const sevs = [...SEVERITY_ORDER, ...Object.keys(project.issues_by_severity).filter((s) => !(SEVERITY_ORDER as readonly string[]).includes(s))].filter((s) => project.issues_by_severity[s]?.length);
  const term = q.trim().toLowerCase();
  const rows = sevs
    .filter((s) => !sevFilter || s === sevFilter)
    .flatMap((s) => project.issues_by_severity[s].map((i: SummaryIssue) => ({ ...i, severity: i.severity || s })))
    .filter((i) => !term || [i.jira_key, i.summary, i.reporter, i.assignee].some((v) => v?.toLowerCase().includes(term)));
  const th = "sticky top-0 z-10 whitespace-nowrap bg-slate-50 px-3 py-2.5 text-xs font-semibold uppercase tracking-wide text-slate-500";

  return (
    <ModalDialog label={project.display_name} onClose={onClose} lightDismiss className="m-auto w-[calc(100%-1.5rem)] max-w-[1500px] overflow-hidden rounded-2xl bg-white p-0 shadow-2xl backdrop:bg-slate-900/60 backdrop:backdrop-blur-sm sm:w-[calc(100%-3rem)]">
      <div className="flex max-h-[calc(100dvh-1.5rem)] w-full flex-col sm:max-h-[calc(100dvh-3rem)]">
        <div className="border-b border-slate-200 px-6 pt-5 pb-4">
          <div className="flex items-start justify-between gap-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className={`h-3 w-3 rounded-full ${STATUS_BAR[color]}`} />
              <h2 className="text-xl font-semibold text-slate-900">{project.display_name}</h2>
              <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-xs text-slate-600">{project.project}</span>
              <span className={`rounded-full border px-3 py-0.5 text-xs font-medium ${STATUS_TEXT[color]}`}>{project.status_message}</span>
            </div>
            <button type="button" aria-label="Close" className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50" onClick={onClose}>Close ✕</button>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              [`Open ${kind === "bug" ? "bugs" : "defects"}`, String(countOf(kind, project))],
              ["Cost", fmtNum(project.total_cost)],
              ["Budget left", fmtNum(project.remaining_budget)],
              ["Budget", fmtNum(project.budget)],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-2.5">
                <div className="text-xs text-slate-500">{label}</div>
                <div className="text-lg font-semibold tabular-nums text-slate-900">{value}</div>
              </div>
            ))}
          </div>
          <div className="mt-3 flex items-center gap-3 text-xs text-slate-600">
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-valuenow={Math.round(usage)} aria-valuemin={0} aria-valuemax={100}>
              <div className={`h-full rounded-full ${STATUS_BAR[color]}`} style={{ width: `${usage}%` }} />
            </div>
            <b className="whitespace-nowrap">{project.budget_usage_percent}% of budget used</b>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-6 py-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" aria-pressed={!sevFilter} onClick={() => setSevFilter(null)} className={`rounded-full border px-3 py-1 text-xs font-medium ${!sevFilter ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 text-slate-600 hover:bg-slate-50"}`}>All</button>
            {sevs.map((s) => (
              <button key={s} type="button" aria-pressed={sevFilter === s} onClick={() => setSevFilter(sevFilter === s ? null : s)} className={`rounded-full border px-3 py-1 text-xs font-medium ${sevFilter === s ? "border-slate-900 bg-slate-900 text-white" : `${SEV_BADGE[s] ?? SEV_BADGE.Trivial} hover:opacity-80`}`}>
                {s} <span className="opacity-70">{project.issues_by_severity[s].length}</span>
              </button>
            ))}
          </div>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search key, summary, reporter, assignee…" aria-label="Search issues" className="w-full max-w-xs rounded-lg border border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-slate-500" />
        </div>

        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full min-w-[1100px] text-left text-sm">
            <caption className="sr-only">Open {kind === "bug" ? "bugs" : "defects"} in {project.display_name}</caption>
            <thead>
              <tr>
                <th scope="col" className={th}>Key</th><th scope="col" className={th}>Severity</th><th scope="col" className={`${th} w-full`}>Summary</th><th scope="col" className={th}>Priority</th><th scope="col" className={th}>Status</th>
                <th scope="col" className={th}>Assignee</th><th scope="col" className={th}>Reporter</th><th scope="col" className={th}>Created</th><th scope="col" className={th}>Age</th>
                {kind === "defect" && <th scope="col" className={th}>Epic / Parent</th>}<th scope="col" className={`${th} text-right`}>Cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((i) => {
                const url = jiraUrl(jiraBrowseBase, i.jira_key);
                return (
                  <tr key={i.jira_key} className="hover:bg-slate-50/70">
                    <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs font-semibold">{url ? <a className="text-blue-700 hover:underline" href={url} target="_blank" rel="noopener noreferrer">{i.jira_key}</a> : i.jira_key}</td>
                    <td className="px-3 py-2.5"><span className={`whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium ${SEV_BADGE[i.severity] ?? SEV_BADGE.Trivial}`}>{i.severity}</span></td>
                    <td className="min-w-[22rem] px-3 py-2.5 text-slate-800">{i.summary ?? "—"}</td>
                    <td className="whitespace-nowrap px-3 py-2.5">{i.priority ?? "—"}</td>
                    <td className="px-3 py-2.5"><span className="whitespace-nowrap rounded bg-slate-100 px-1.5 py-0.5 text-xs">{i.status ?? "—"}</span></td>
                    <td className="whitespace-nowrap px-3 py-2.5">{i.assignee ?? <span className="text-slate-400">Unassigned</span>}</td>
                    <td className="whitespace-nowrap px-3 py-2.5">{i.reporter ?? "—"}</td>
                    <td className="whitespace-nowrap px-3 py-2.5">{formatDay(i.created_date)}</td>
                    <td className="px-3 py-2.5"><span className={`${BADGE_BASE} ${ageClass(i.age_days)}`}>{i.age_days != null ? `${i.age_days}d` : "—"}</span></td>
                    {kind === "defect" && <td className="whitespace-nowrap px-3 py-2.5">{i.epic_parent ?? "—"}</td>}
                    <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{fmtNum(i.cost)}</td>
                  </tr>
                );
              })}
              {rows.length === 0 && <tr><td colSpan={kind === "defect" ? 11 : 10} className="px-3 py-10 text-center text-slate-500">No issues match.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="border-t border-slate-100 px-6 py-2.5 text-xs text-slate-500">Showing {rows.length} issue{rows.length === 1 ? "" : "s"}</div>
      </div>
    </ModalDialog>
  );
}
