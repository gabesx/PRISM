"use client";

import { useEffect, useMemo, useState } from "react";
import type { ReleaseDetail, ReleaseSummary, VersionListItem } from "@/lib/performance/releaseAnalytics/load";
import type { FactorStatus, Verdict } from "@/lib/performance/releaseAnalytics/readiness";

type Load<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ok"; data: T };

const VERDICT: Record<Verdict, { label: string; cls: string; help: string }> = {
  ready: { label: "Ready", cls: "border-emerald-300 bg-emerald-50 text-emerald-800", help: "Nothing in the captured evidence argues against release." },
  at_risk: { label: "At risk", cls: "border-amber-300 bg-amber-50 text-amber-900", help: "Something is unfinished or conditional." },
  blocked: { label: "Blocked", cls: "border-red-300 bg-red-50 text-red-800", help: "Evidence shows a blocking problem." },
  unknown: { label: "Unknown", cls: "border-slate-300 bg-slate-100 text-slate-700", help: "Not enough evidence to say." },
};
const FACTOR: Record<FactorStatus, { label: string; cls: string }> = {
  pass: { label: "Pass", cls: "bg-emerald-100 text-emerald-800" },
  warn: { label: "Warn", cls: "bg-amber-100 text-amber-900" },
  fail: { label: "Fail", cls: "bg-red-100 text-red-800" },
  unknown: { label: "Unknown", cls: "bg-slate-200 text-slate-700" },
};

function useApi<T>(url: string | null): Load<T> {
  // Stored with the url it answers, so a changed url reads as "loading" without writing state inside the effect body.
  const [done, setDone] = useState<{ url: string; result: Load<T> } | null>(null);
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    fetch(url, { cache: "no-store" })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok || body.success === false) setDone({ url, result: { status: "error", message: res.status === 404 ? "NOT_FOUND" : (body.message ?? "Could not load this.") } });
        else setDone({ url, result: { status: "ok", data: body as T } });
      })
      .catch(() => {
        if (!cancelled) setDone({ url, result: { status: "error", message: "Network error. Please try again." } });
      });
    return () => {
      cancelled = true;
    };
  }, [url]);
  return url !== null && done?.url === url ? done.result : { status: "loading" };
}

const DELIVERY: Record<string, string> = { delivered: "Delivered", cancelled: "Cancelled", not_done: "Not done", ambiguous: "Done, no resolution", unknown: "Unmapped status", unavailable: "Unavailable" };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC" : "—");

function Readiness({ r }: { r: ReleaseDetail }) {
  const v = VERDICT[r.readiness.verdict];
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="Release readiness">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-sm font-semibold text-slate-900">Release readiness</h2>
        <span title={v.help} className={`rounded-full border px-3 py-1 text-sm font-semibold ${v.cls}`}>{v.label}</span>
        <span className="text-xs text-slate-500">{r.readiness.disclaimer}</span>
      </div>
      <ul className="mt-3 divide-y divide-slate-100 text-sm">
        {r.readiness.factors.map((f) => (
          <li key={f.id} className="flex flex-wrap items-start gap-x-3 gap-y-0.5 py-1.5">
            <span className={`w-20 shrink-0 rounded px-2 py-0.5 text-center text-xs font-medium ${FACTOR[f.status].cls}`}>{FACTOR[f.status].label}</span>
            <span className="w-48 shrink-0 font-medium text-slate-800">{f.label}</span>
            <span className="min-w-0 flex-1 text-slate-600">{f.detail}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ScopeBar({ r }: { r: ReleaseDetail }) {
  const s = r.scope;
  const parts = [
    { label: "Delivered", n: s.delivered, cls: "bg-emerald-500" },
    { label: "Not done", n: s.notDone, cls: "bg-amber-500" },
    { label: "Cannot establish", n: s.undetermined, cls: "bg-slate-400" },
    { label: "Cancelled", n: s.cancelled, cls: "bg-slate-300" },
  ];
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="Scope progress">
      <h2 className="text-sm font-semibold text-slate-900">Scope progress</h2>
      {s.total === 0 ? <p className="mt-2 text-sm text-slate-500">No issues are linked to this version in the captured data.</p> : (
        <>
          <div className="mt-3 flex h-4 overflow-hidden rounded bg-slate-100" role="img" aria-label={parts.map((p) => `${p.label} ${p.n}`).join(", ")}>
            {parts.map((p) => p.n > 0 && <span key={p.label} className={p.cls} style={{ width: `${(p.n / s.total) * 100}%` }} />)}
          </div>
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">{parts.map((p) => <li key={p.label}><span className={`mr-1 inline-block h-2 w-2 rounded-full ${p.cls}`} />{p.label} {p.n}</li>)}</ul>
          <p className="mt-2 text-xs text-slate-500">Cancelled work is excluded from the completion denominator. Delivered means Done with a real resolution at the time of the last sync.</p>
        </>
      )}
      <p className="mt-2 text-xs text-slate-500"><b>Scope changes:</b> {r.scopeChanges.addedSinceCapture} added and {r.scopeChanges.removedSinceCapture} removed since {when(r.scopeChanges.observedSince)}. {r.scopeChanges.note}</p>
    </section>
  );
}

function Defects({ r }: { r: ReleaseDetail }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="Defect breakdown">
      <h2 className="text-sm font-semibold text-slate-900">Defects</h2>
      <p className="mt-1 text-sm text-slate-600">{r.defects.total} total · {r.defects.open} open · <b className={r.defects.criticalOpen ? "text-red-700" : ""}>{r.defects.criticalOpen} critical/blocker open</b></p>
      {r.defects.bySeverity.length === 0 ? <p className="mt-2 text-sm text-slate-500">No bugs or defects are linked to this version.</p> : (
        <table className="mt-2 w-full text-left text-sm"><thead className="text-xs uppercase text-slate-500"><tr><th className="py-1">Severity</th><th className="py-1 text-right">Open</th><th className="py-1 text-right">Closed</th></tr></thead>
          <tbody className="divide-y divide-slate-100">{r.defects.bySeverity.map((s) => <tr key={s.severity}><td className="py-1">{s.severity}</td><td className="py-1 text-right tabular-nums">{s.open}</td><td className="py-1 text-right tabular-nums">{s.closed}</td></tr>)}</tbody></table>
      )}
    </section>
  );
}

function Qa({ r }: { r: ReleaseDetail }) {
  const qa = r.qa;
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="QA evidence">
      <h2 className="text-sm font-semibold text-slate-900">QA evidence</h2>
      {qa.access === "restricted" && <p className="mt-2 text-sm text-slate-600">QA reports are not available with your performance visibility, so QA sign-off and test evidence are shown as Unknown.</p>}
      {qa.access === "granted" && !qa.linked && <p className="mt-2 text-sm text-slate-600">No Test Completion Report is linked to this version. An administrator can link one below. A Done issue is not QA approval.</p>}
      {qa.access === "granted" && qa.linked && (
        <div className="mt-2 space-y-2 text-sm">
          <p className="text-slate-700">Report: <b>{qa.projectKey} · {qa.release}</b> · overall status <b>{qa.overallStatus || "not set"}</b>{qa.releasedOn && <> · live on {qa.releasedOn}</>}</p>
          <div><div className="text-xs font-medium uppercase text-slate-500">Sign-off</div>{qa.signoffs.length === 0 ? <p className="text-slate-500">No sign-off recorded.</p> : <ul>{qa.signoffs.map((s, i) => <li key={i}>{s.name} ({s.role}): <b>{s.decision}</b> {s.date && <span className="text-slate-500">{s.date}</span>}</li>)}</ul>}</div>
          <div><div className="text-xs font-medium uppercase text-slate-500">Test types</div>{qa.testTypes.length === 0 ? <p className="text-slate-500">None recorded.</p> : <ul>{qa.testTypes.map((t, i) => <li key={i}>{t.name}: {t.status}</li>)}</ul>}</div>
          <div><div className="text-xs font-medium uppercase text-slate-500">Exit criteria</div>{qa.exitCriteria.length === 0 ? <p className="text-slate-500">None recorded.</p> : <ul>{qa.exitCriteria.map((c, i) => <li key={i}>{c.criterion}: {c.result || "no result"}</li>)}</ul>}</div>
          <p className="text-xs text-slate-500">QA sign-off is QA&apos;s decision. It is not release approval.</p>
        </div>
      )}
    </section>
  );
}

function Completeness({ r, restricted }: { r: ReleaseDetail; restricted: boolean }) {
  const warnings: string[] = [];
  if (r.partlyVisible) warnings.push("Part of this release is outside your visibility. It is assessed as Unknown rather than as a whole.");
  if (r.data.historyIncomplete > 0) warnings.push(`${r.data.historyIncomplete} of ${r.issues.length} issues have no complete history, so their delivery state may be unavailable.`);
  if (r.data.syncAgeHours === null) warnings.push("No successful Jira sync is on record.");
  else if (r.data.syncAgeHours > 36) warnings.push(`The last successful Jira sync was ${Math.round(r.data.syncAgeHours)} hours ago.`);
  if (restricted) warnings.push("Showing only the people in your performance visibility.");
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="Completeness">
      <h2 className="text-sm font-semibold text-slate-900">Data completeness</h2>
      <p className="mt-1 text-xs text-slate-500">Last Jira sync {when(r.data.lastSyncAt)} · version data refreshed {when(r.data.versionLastSeenAt)}</p>
      {warnings.length === 0 ? <p className="mt-2 text-sm text-emerald-700">No completeness warnings.</p> : <ul className="mt-2 space-y-1">{warnings.map((w) => <li key={w} className="rounded-md bg-amber-50 p-2 text-xs text-amber-900">{w}</li>)}</ul>}
    </section>
  );
}

function Drilldown({ r }: { r: ReleaseDetail }) {
  const [only, setOnly] = useState<"all" | "open" | "defects">("all");
  const rows = r.issues.filter((i) => (only === "all" ? true : only === "open" ? i.delivery !== "delivered" && i.delivery !== "cancelled" : i.defect));
  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm" aria-label="Issue drilldown">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <h2 className="text-sm font-semibold text-slate-900">Issues ({rows.length})</h2>
        <div className="flex gap-1 text-xs" role="group" aria-label="Issue filter">
          {(["all", "open", "defects"] as const).map((f) => <button key={f} type="button" aria-pressed={only === f} onClick={() => setOnly(f)} className={`rounded-lg border px-2.5 py-1 ${only === f ? "border-slate-700 bg-slate-800 text-white" : "border-slate-300 text-slate-700 hover:bg-slate-50"}`}>{{ all: "All", open: "Not finished", defects: "Defects" }[f]}</button>)}
        </div>
      </div>
      {rows.length === 0 ? <p className="px-4 py-3 text-sm text-slate-500">No issues in this view.</p> : (
        <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-xs uppercase text-slate-500"><tr><th className="px-4 py-2">Issue</th><th className="px-2 py-2">Type</th><th className="px-2 py-2">Severity</th><th className="px-2 py-2">Status</th><th className="px-2 py-2">Result</th></tr></thead>
          <tbody className="divide-y divide-slate-100">{rows.map((i) => <tr key={i.key}><td className="px-4 py-1.5"><span className="font-medium text-slate-900">{i.key}</span> <span className="text-slate-500">{i.summary}</span></td><td className="px-2 py-1.5">{i.type ?? "—"}</td><td className={`px-2 py-1.5 ${i.critical ? "font-medium text-red-700" : ""}`}>{i.severity ?? "—"}</td><td className="px-2 py-1.5">{i.status ?? "—"}</td><td className="px-2 py-1.5">{DELIVERY[i.delivery] ?? i.delivery}</td></tr>)}</tbody></table></div>
      )}
    </section>
  );
}

function LinkManager() {
  const data = useApi<{ versions: Array<{ versionId: number; projectKey: string; name: string; reportId: number | null }>; reports: Array<{ id: number; projectKey: string; release: string }> }>("/api/performance/releases/links");
  const [versionId, setVersionId] = useState("");
  const [reportId, setReportId] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  if (data.status !== "ok") return data.status === "loading" ? <p className="text-sm text-slate-500">Loading links…</p> : <p role="alert" className="text-sm text-red-700">{data.message}</p>;
  const save = async () => {
    const res = await fetch("/api/performance/releases/links", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: Number(versionId), reportId: reportId ? Number(reportId) : null }) });
    const body = await res.json().catch(() => ({}));
    setMsg(res.ok ? "Saved. Reload to see it applied." : (body.message ?? "Could not save."));
  };
  const select = "rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm";
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="Link a version to a report">
      <h2 className="text-sm font-semibold text-slate-900">Link a version to its Test Completion Report</h2>
      <p className="mt-1 text-xs text-slate-500">An explicit mapping, recorded in the audit log. Nothing is matched by name or date.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <select aria-label="Version" className={select} value={versionId} onChange={(e) => { setVersionId(e.target.value); const v = data.data.versions.find((x) => String(x.versionId) === e.target.value); setReportId(v?.reportId ? String(v.reportId) : ""); }}><option value="">Choose a version</option>{data.data.versions.map((v) => <option key={v.versionId} value={v.versionId}>{v.projectKey} · {v.name}{v.reportId ? " (linked)" : ""}</option>)}</select>
        <select aria-label="Report" className={select} value={reportId} onChange={(e) => setReportId(e.target.value)}><option value="">No report (unlink)</option>{data.data.reports.map((r) => <option key={r.id} value={r.id}>{r.projectKey} · {r.release}</option>)}</select>
        <button type="button" disabled={!versionId} onClick={save} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-40">Save link</button>
      </div>
      {msg && <p role="status" className="mt-2 text-sm text-slate-600">{msg}</p>}
    </section>
  );
}

export default function ReleaseAnalyticsView({ isAdmin }: { isAdmin: boolean }) {
  const [project, setProject] = useState("");
  const [versionId, setVersionId] = useState<number | null>(null);
  const q = project ? `&project=${encodeURIComponent(project)}` : "";
  const list = useApi<{ versions: VersionListItem[]; restricted: boolean }>(`/api/performance/releases?view=list${q}`);
  const compare = useApi<{ releases: ReleaseSummary[] }>(`/api/performance/releases?view=compare${q}`);
  const versions = useMemo(() => (list.status === "ok" ? list.data.versions : []), [list]);
  const activeId = versionId !== null && versions.some((v) => v.versionId === versionId) ? versionId : (versions[0]?.versionId ?? null);
  const detail = useApi<{ release: ReleaseDetail; restricted: boolean }>(activeId ? `/api/performance/releases?view=detail&versionId=${activeId}${q}` : null);
  const projects = useMemo(() => [...new Set(versions.map((v) => v.projectKey))].sort(), [versions]);
  const select = "rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-700";

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Release analytics</h1>
          <p className="text-sm text-slate-500">Jira versions, scope, defects and QA evidence, with an advisory readiness view. It never approves or authorizes a release.</p>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filters">
          <select aria-label="Project" className={select} value={project} onChange={(e) => setProject(e.target.value)}><option value="">All projects</option>{projects.map((p) => <option key={p}>{p}</option>)}</select>
          <select aria-label="Version" className={select} value={activeId ?? ""} onChange={(e) => setVersionId(Number(e.target.value))} disabled={versions.length === 0}>{versions.map((v) => <option key={v.versionId} value={v.versionId}>{v.projectKey} · {v.name}{v.released ? " · released" : ""}</option>)}</select>
        </div>
      </header>

      {list.status === "loading" && <p className="text-sm text-slate-500" role="status">Loading releases…</p>}
      {list.status === "error" && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{list.message}</p>}
      {list.status === "ok" && versions.length === 0 && (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-600">
          <p className="font-medium text-slate-800">No Jira versions have been captured for this view yet.</p>
          <p className="mt-1">Release analytics need Jira fix-version data. An administrator can switch on metadata capture.</p>
        </div>
      )}
      {detail.status === "loading" && activeId !== null && <p className="text-sm text-slate-500" role="status">Loading release…</p>}
      {detail.status === "error" && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{detail.message === "NOT_FOUND" ? "No issues from this release are visible to you." : detail.message}</p>}

      {detail.status === "ok" && (() => {
        const r = detail.data.release;
        return (
          <>
            <p className="text-sm text-slate-600">{r.version.projectKey} · {r.version.name} · {r.version.released ? "marked released in Jira" : "unreleased in Jira"}{r.version.archived ? " · archived" : ""}</p>
            <dl className="grid gap-x-6 gap-y-1 rounded-xl border border-slate-200 bg-white p-4 text-sm shadow-sm sm:grid-cols-3" aria-label="Release dates">
              <div><dt className="text-xs text-slate-500">Planned release date</dt><dd className="font-medium">{r.version.plannedReleaseDate ?? <span className="font-normal text-slate-500">{r.version.released ? "Not kept separately once released" : "Not set"}</span>}</dd></div>
              <div><dt className="text-xs text-slate-500">Jira version release date</dt><dd className="font-medium">{r.version.jiraReleaseDate ?? "—"}<span className="block text-xs font-normal text-slate-500">The one date Jira keeps on the version. Not proof of deployment.</span></dd></div>
              <div><dt className="text-xs text-slate-500">Actual deployment date</dt><dd className="font-medium">{r.deployment.date ?? <span className="font-normal text-slate-500">{r.deployment.status === "restricted" ? "Restricted" : "Unavailable"}</span>}<span className="block text-xs font-normal text-slate-500">{r.deployment.note}</span></dd></div>
            </dl>
            <Readiness r={r} />
            <div className="grid gap-4 lg:grid-cols-2"><ScopeBar r={r} /><Defects r={r} /></div>
            <div className="grid gap-4 lg:grid-cols-2"><Qa r={r} /><Completeness r={r} restricted={detail.data.restricted} /></div>
            <Drilldown r={r} />
          </>
        );
      })()}

      {compare.status === "ok" && compare.data.releases.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="Version comparison">
          <h2 className="mb-2 text-sm font-semibold text-slate-900">Recent versions</h2>
          <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-xs uppercase text-slate-500"><tr><th className="px-2 py-1">Version</th><th className="px-2 py-1">Jira release date</th><th className="px-2 py-1 text-right">Issues</th><th className="px-2 py-1 text-right">Delivered</th><th className="px-2 py-1 text-right">Open defects</th><th className="px-2 py-1 text-right">Critical open</th><th className="px-2 py-1">Readiness</th></tr></thead>
            <tbody className="divide-y divide-slate-100">{compare.data.releases.map((c) => <tr key={c.versionId}><td className="px-2 py-1">{c.projectKey} · {c.name}</td><td className="px-2 py-1">{c.jiraReleaseDate ?? "—"}</td><td className="px-2 py-1 text-right tabular-nums">{c.total}</td><td className="px-2 py-1 text-right tabular-nums">{c.delivered}</td><td className="px-2 py-1 text-right tabular-nums">{c.openDefects}</td><td className="px-2 py-1 text-right tabular-nums">{c.criticalOpen}</td><td className="px-2 py-1"><span className={`rounded-full border px-2 py-0.5 text-xs ${VERDICT[c.verdict as Verdict]?.cls ?? ""}`}>{VERDICT[c.verdict as Verdict]?.label ?? c.verdict}</span></td></tr>)}</tbody></table></div>
        </section>
      )}

      {isAdmin && <LinkManager />}
    </div>
  );
}
