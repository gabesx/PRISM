"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { loadClassificationOverview, previewPolicy } from "@/lib/classification/overview";

type Overview = Awaited<ReturnType<typeof loadClassificationOverview>>;
type Preview = NonNullable<Awaited<ReturnType<typeof previewPolicy>>>;
type ProjectRow = Overview["projects"][number];

const IDENTITY: Record<string, { label: string; cls: string }> = {
  work_item: { label: "Work item", cls: "bg-sky-50 text-sky-800 border-sky-200" },
  defect: { label: "Defect", cls: "bg-rose-50 text-rose-800 border-rose-200" },
  test_case: { label: "Test case", cls: "bg-emerald-50 text-emerald-800 border-emerald-200" },
  test_execution: { label: "Test execution", cls: "bg-emerald-50 text-emerald-800 border-emerald-200" },
  test_type: { label: "Test (role unassigned)", cls: "bg-amber-50 text-amber-800 border-amber-200" },
  container: { label: "Container", cls: "bg-slate-100 text-slate-700 border-slate-300" },
  other: { label: "Other", cls: "bg-slate-50 text-slate-600 border-slate-200" },
  unknown: { label: "Unclassified", cls: "bg-white text-slate-500 border-slate-300" },
};
const ROLE: Record<string, string> = { requirement: "Requirement", delivery_work: "Delivery work", child_work: "Child work", initiative: "Initiative", test_design_evidence: "Test design evidence", test_execution_evidence: "Test execution evidence", defect_evidence: "Defect evidence", release_tracking: "Release tracking", test_planning: "Test planning", test_grouping: "Test grouping", discovery: "Discovery", planning_container: "Planning container" };
const STATUS: Record<string, string> = { integrated: "Uses the shared classification", shadow: "Previewed read-only", same_settings: "Reads the same settings", not_migrated: "Own rule, not migrated", no_type_logic: "No issue-type logic" };
const METRIC: Record<string, string> = { requirement_coverage_denominator: "Requirement coverage denominator", sprint_delivery_scope: "Sprint delivery scope", release_scope: "Release scope", workload_scope: "Workload scope", capacity_demand: "Capacity demand", defect_metrics: "Defect metrics" };

const CARD = "rounded-lg border border-slate-200 bg-white p-4";
const BTN = "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 disabled:cursor-not-allowed disabled:opacity-50";

function Badge({ identity }: { identity: string }) {
  const b = IDENTITY[identity] ?? IDENTITY.unknown;
  return <span className={`inline-block rounded-full border px-2 py-0.5 text-xs font-medium ${b.cls}`}>{b.label}</span>;
}

async function call<T>(url: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; message: string }> {
  try {
    const res = await fetch(url, { cache: "no-store", ...init });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.success === false) return { ok: false, message: body.message ?? "Request failed." };
    return { ok: true, data: body as T };
  } catch {
    return { ok: false, message: "Network error. Please try again." };
  }
}

function PreviewCard({ p }: { p: Preview }) {
  const e = p.evidence;
  return (
    <div className="mt-2 space-y-1 rounded-lg bg-slate-50 p-3 text-sm" role="region" aria-label="Impact preview">
      <p className="font-medium text-slate-800">Preview for {p.project.projectKey}. Nothing has been changed yet.</p>
      <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-3">
        <div><dt className="text-xs text-slate-500">Current requirement candidates</dt><dd className="font-medium">{p.denominator.now.toLocaleString("en-GB")} <span className="text-xs font-normal text-slate-500">({p.requirementTypes.now.join(", ") || "none"})</span></dd></div>
        <div><dt className="text-xs text-slate-500">Proposed total</dt><dd className="font-medium">{p.denominator.proposed.toLocaleString("en-GB")} <span className="text-xs font-normal text-slate-500">({p.requirementTypes.proposed.join(", ") || "none"})</span></dd></div>
        <div><dt className="text-xs text-slate-500">Additional candidates</dt><dd className="font-medium">{p.denominator.additional > 0 ? "+" : ""}{p.denominator.additional.toLocaleString("en-GB")}</dd></div>
      </dl>
      {e.available ? (
        <p className="text-xs text-slate-700">With qualifying test evidence: {e.withEvidenceNow} now, {e.withEvidenceProposed} proposed. Without: {e.withoutEvidenceNow} now, {e.withoutEvidenceProposed} proposed. Coverage would move from {e.coveragePctNow ?? "Unavailable"}% to {e.coveragePctProposed ?? "Unavailable"}%.</p>
      ) : (
        <p className="text-xs text-slate-700">Coverage: <b>Unavailable</b>. {e.note}</p>
      )}
      <p className="text-xs text-slate-500">{p.note}</p>
    </div>
  );
}

function ProjectPolicies({ projects, readOnly, onSaved }: { projects: ProjectRow[]; readOnly: boolean; onSaved: () => void }) {
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ key: string; state: "loading" | "error" | "ok"; data?: Preview; message?: string } | null>(null);
  const [msg, setMsg] = useState<{ key: string; text: string; ok: boolean } | null>(null);
  const rows = useMemo(() => projects.filter((p) => p.issues > 0 || p.policy).filter((p) => !filter.trim() || `${p.projectKey} ${p.name}`.toLowerCase().includes(filter.trim().toLowerCase())), [projects, filter]);

  const taskTypeOf = (p: ProjectRow) => p.byType.find((t) => t.typeName.toLowerCase() === "task")?.typeName ?? null;
  const taskOn = (p: ProjectRow) => { const t = taskTypeOf(p); return !!t && p.requirementTypes.some((x) => x.toLowerCase() === t.toLowerCase()); };

  async function toggle(p: ProjectRow) {
    const task = taskTypeOf(p);
    if (!task) return;
    setMsg(null);
    const turningOn = !taskOn(p);
    const include = turningOn ? [...new Set([...(p.policy?.include ?? []), task])] : (p.policy?.include ?? []).filter((x) => x.toLowerCase() !== task.toLowerCase());
    const exclude = (p.policy?.exclude ?? []).filter((x) => x.toLowerCase() !== task.toLowerCase());
    setOpen(p.projectKey);
    setPreview({ key: p.projectKey, state: "loading" });
    const r = await call<{ preview: Preview }>(`/api/settings/jira-classification/preview?project=${encodeURIComponent(p.projectKey)}&include=${encodeURIComponent(include.join(","))}&exclude=${encodeURIComponent(exclude.join(","))}`);
    setPreview(r.ok ? { key: p.projectKey, state: "ok", data: r.data.preview } : { key: p.projectKey, state: "error", message: r.message });
  }

  async function save(p: ProjectRow) {
    const task = taskTypeOf(p);
    if (!task) return;
    const turningOn = !taskOn(p);
    const include = turningOn ? [...new Set([...(p.policy?.include ?? []), task])] : (p.policy?.include ?? []).filter((x) => x.toLowerCase() !== task.toLowerCase());
    const exclude = (p.policy?.exclude ?? []).filter((x) => x.toLowerCase() !== task.toLowerCase());
    const empty = include.length === 0 && exclude.length === 0;
    const r = empty
      ? await call(`/api/settings/jira-classification`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "remove_project_policy", projectKey: p.projectKey }) })
      : await call(`/api/settings/jira-classification`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "set_project_policy", projectKey: p.projectKey, jiraProjectId: p.jiraProjectId, include, exclude }) });
    setMsg({ key: p.projectKey, ok: r.ok, text: r.ok ? "Policy saved. No published metric has changed: activating a metric policy is a separate approval." : r.message });
    if (r.ok) { setOpen(null); setPreview(null); onSaved(); }
  }

  return (
    <section className={`${CARD} space-y-3`} aria-labelledby="jc-proj-h">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 id="jc-proj-h" className="text-sm font-semibold text-slate-900">Project policies</h3>
          <p className="text-xs text-slate-500">Story is a requirement everywhere by default. Task is delivery work unless a project opts in. Saving a policy stores your intent only.</p>
        </div>
        <label className="text-xs text-slate-600">Find a project <input className="ml-1 rounded-lg border border-slate-300 px-2 py-1 text-sm" value={filter} onChange={(e) => setFilter(e.target.value)} /></label>
      </div>
      {rows.length === 0 ? <p className="text-sm text-slate-500">No projects match.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500"><tr><th className="px-2 py-1">Project</th><th className="px-2 py-1">Identity</th><th className="px-2 py-1 text-right">Issues</th><th className="px-2 py-1">Work items</th><th className="px-2 py-1">Effective requirement types</th><th className="px-2 py-1">Policy</th><th className="px-2 py-1">Task</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((p) => {
                const task = taskTypeOf(p);
                const isOpen = open === p.projectKey;
                return (
                  <tr key={p.projectKey} className="align-top">
                    <td className="px-2 py-1.5"><span className="font-medium text-slate-900">{p.projectKey}</span><span className="block text-xs text-slate-500">{p.name}</span></td>
                    <td className="px-2 py-1.5 text-xs">{p.hasStableId ? <span className="text-emerald-700">Jira project id</span> : <span className="text-amber-700" title="Jira has not supplied this project's stable id yet, so the policy matches on the project key.">Key only</span>}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{p.issues.toLocaleString("en-GB")}</td>
                    <td className="px-2 py-1.5 text-xs text-slate-600">{p.byType.slice(0, 3).map((t) => `${t.typeName} ${t.count.toLocaleString("en-GB")}`).join(" · ") || "none"}</td>
                    <td className="px-2 py-1.5 text-xs">{p.requirementTypes.join(", ") || "none"}</td>
                    <td className="px-2 py-1.5 text-xs text-slate-600">{p.policy ? <>Override{p.policy.include.length ? `: +${p.policy.include.join(", ")}` : ""}{p.policy.exclude.length ? ` −${p.policy.exclude.join(", ")}` : ""}<span className="block text-slate-400">{p.policy.updatedAt ? new Date(p.policy.updatedAt).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : ""}</span></> : "Organisation default"}</td>
                    <td className="px-2 py-1.5">
                      {task ? (
                        <label className="flex items-start gap-2 text-xs text-slate-700">
                          <input type="checkbox" checked={taskOn(p)} disabled={readOnly} onChange={() => void toggle(p)} aria-label={`Count Tasks as requirements for ${p.projectKey}`} className="mt-0.5" />
                          <span>Count Tasks as requirements for this project</span>
                        </label>
                      ) : <span className="text-xs text-slate-400">No Task issues</span>}
                      {isOpen && preview?.key === p.projectKey && (
                        <div className="mt-2 max-w-xl">
                          {preview.state === "loading" && <p className="text-xs text-slate-500" role="status">Computing the preview…</p>}
                          {preview.state === "error" && <p role="alert" className="text-xs text-red-700">{preview.message}</p>}
                          {preview.state === "ok" && preview.data && <PreviewCard p={preview.data} />}
                          <p className="mt-1 text-xs text-slate-500">When enabled, eligible Task issues in this Jira project may enter the requirement coverage denominator. This does not prove that they have test coverage.</p>
                          <div className="mt-2 flex gap-2"><button type="button" className={BTN} onClick={() => void save(p)} disabled={preview.state !== "ok"}>{taskOn(p) ? "Turn off and save" : "Turn on and save"}</button><button type="button" className={BTN} onClick={() => { setOpen(null); setPreview(null); }}>Cancel</button></div>
                        </div>
                      )}
                      {msg?.key === p.projectKey && <p role="status" className={`mt-1 text-xs ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.text}</p>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function JiraClassificationPanel({ readOnly = false }: { readOnly?: boolean }) {
  const [state, setState] = useState<{ status: "loading" } | { status: "error"; message: string } | { status: "ok"; data: Overview }>({ status: "loading" });
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  useEffect(() => {
    let cancelled = false;
    call<Overview>("/api/settings/jira-classification").then((r) => {
      if (cancelled) return;
      setState(r.ok ? { status: "ok", data: r.data } : { status: "error", message: r.message });
    });
    return () => { cancelled = true; };
  }, [nonce]);

  if (state.status === "loading") return <p className="text-sm text-slate-500" role="status">Loading the classification…</p>;
  if (state.status === "error") return <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{state.message}</p>;
  const o = state.data;
  return (
    <div className="mt-4 space-y-4" aria-label="Jira issue classification overview">
      <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
        <p className="font-medium">One classification for every module</p>
        <p className="text-xs">Three separate questions. <b>Identity</b>: what kind of issue is this (set in the lists above and in the project status digest). <b>Role</b>: what purpose it serves in an analysis. <b>Eligibility</b>: whether it may count in one metric. A classification never proves a metric on its own; evidence is checked separately. Nothing below changes a published number.</p>
      </div>
      {o.conflicts.length > 0 && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <p className="font-medium">{o.conflicts.length} issue type{o.conflicts.length === 1 ? " has" : "s have"} more than one identity and {o.conflicts.length === 1 ? "is" : "are"} treated as Unclassified</p>
          <ul className="mt-1 list-disc pl-5 text-xs">{o.conflicts.map((c) => <li key={c.type}>{c.message}</li>)}</ul>
        </div>
      )}
      <section className={`${CARD} space-y-2`} aria-labelledby="jc-types-h">
        <h3 id="jc-types-h" className="text-sm font-semibold text-slate-900">Issue types seen in Jira</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500"><tr><th className="px-2 py-1">Issue type</th><th className="px-2 py-1 text-right">Issues</th><th className="px-2 py-1">Identity</th><th className="px-2 py-1">Default role</th><th className="px-2 py-1">Source</th><th className="px-2 py-1">Read by</th><th className="px-2 py-1">Notes</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {o.types.map((t) => (
                <tr key={t.typeName} className="align-top">
                  <td className="px-2 py-1.5 font-medium text-slate-900">{t.typeName}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{t.issues.toLocaleString("en-GB")}</td>
                  <td className="px-2 py-1.5"><Badge identity={t.identity} /></td>
                  <td className="px-2 py-1.5 text-xs">{t.roles.map((r) => ROLE[r] ?? r).join(", ") || "none"}</td>
                  <td className="px-2 py-1.5 text-xs text-slate-600">{t.identity === "unknown" ? "Not configured" : "Organisation settings"}</td>
                  <td className="px-2 py-1.5 text-xs text-slate-600">{t.modules.join(", ") || "none"}</td>
                  <td className="px-2 py-1.5 text-xs text-amber-800">{t.conflict ?? t.warnings[0] ?? (t.identity === "unknown" ? "Add it to one of the lists to classify it." : "")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <ProjectPolicies projects={o.projects} readOnly={readOnly} onSaved={reload} />
      {o.projectIds.withStableId < o.projectIds.total && (
        <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">Jira project ids are known for {o.projectIds.withStableId} of {o.projectIds.total} projects. Policies for the others match on the project key, which would stop matching if Jira renamed the key.</p>
      )}
      <section className={`${CARD} space-y-2`} aria-labelledby="jc-cmp-h">
        <h3 id="jc-cmp-h" className="text-sm font-semibold text-slate-900">Current versus proposed (read-only)</h3>
        <p className="text-xs text-slate-500">How many issues each metric counts today and would count under the shared classification. This is a comparison only; no metric uses the proposal.</p>
        <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-xs uppercase text-slate-500"><tr><th className="px-2 py-1">Metric</th><th className="px-2 py-1 text-right">Current</th><th className="px-2 py-1 text-right">Proposed</th><th className="px-2 py-1 text-right">Difference</th><th className="px-2 py-1">Largest changes</th></tr></thead>
          <tbody className="divide-y divide-slate-100">{o.comparison.map((c) => <tr key={c.metric} className="align-top"><td className="px-2 py-1.5"><span className="font-medium">{METRIC[c.metric] ?? c.metric}</span><span className="block text-xs text-slate-500">{c.description}</span></td><td className="px-2 py-1.5 text-right tabular-nums">{c.current.toLocaleString("en-GB")}</td><td className="px-2 py-1.5 text-right tabular-nums">{c.proposed.toLocaleString("en-GB")}</td><td className="px-2 py-1.5 text-right tabular-nums">{c.delta > 0 ? "+" : ""}{c.delta.toLocaleString("en-GB")}</td><td className="px-2 py-1.5 text-xs text-slate-600">{c.byType.slice(0, 3).map((t) => `${t.typeName} ${t.current.toLocaleString("en-GB")}→${t.proposed.toLocaleString("en-GB")}`).join(" · ") || "none"}</td></tr>)}</tbody></table></div>
      </section>
      <details className={CARD}>
        <summary className="cursor-pointer text-sm font-semibold text-slate-900">Which modules use this classification</summary>
        <div className="mt-2 overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-xs uppercase text-slate-500"><tr><th className="px-2 py-1">Phase</th><th className="px-2 py-1">Module</th><th className="px-2 py-1">Today</th><th className="px-2 py-1">Status</th></tr></thead>
          <tbody className="divide-y divide-slate-100">{o.consumers.map((c) => <tr key={c.module} className="align-top"><td className="px-2 py-1.5 text-xs">{c.phase}</td><td className="px-2 py-1.5">{c.module}</td><td className="px-2 py-1.5 text-xs text-slate-600">{c.today}{c.note ? <span className="block text-slate-400">{c.note}</span> : null}</td><td className="px-2 py-1.5 text-xs">{STATUS[c.status]}</td></tr>)}</tbody></table></div>
      </details>
      <p className="text-xs text-slate-500">Policy version {o.policyVersion}. {o.note}</p>
    </div>
  );
}
