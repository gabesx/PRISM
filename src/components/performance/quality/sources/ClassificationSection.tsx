"use client";

import { CARD, type ClassificationView } from "./shared";

const IDENTITY: Record<string, string> = { work_item: "Work item", defect: "Defect", test_case: "Test case", test_execution: "Test execution", test_type: "Test (role unassigned)", container: "Container", other: "Other", unknown: "Unclassified" };
const ROLE: Record<string, string> = { requirement: "Requirement", delivery_work: "Delivery work", child_work: "Child work", initiative: "Initiative", test_design_evidence: "Test design evidence", test_execution_evidence: "Test execution evidence", defect_evidence: "Defect evidence", release_tracking: "Release tracking", test_planning: "Test planning", test_grouping: "Test grouping", discovery: "Discovery", planning_container: "Planning container" };

/** Read-only view of the shared classification. Identity comes from the organisation settings; this page only assigns Phase 6 roles on top of it. */
export default function ClassificationSection({ view }: { view: ClassificationView }) {
  const unresolved = view.types.filter((t) => t.identity === "unknown" || t.identity === "test_type");
  return (
    <section className={`${CARD} space-y-3`} aria-labelledby="qs-cls-h">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="qs-cls-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Issue classification</h2>
          <p className="text-sm text-slate-600">What each type IS comes from the organisation settings and is read-only here. This page assigns the Phase 6 role (for example test case versus test execution) on top of it. A classification never proves evidence by itself.</p>
        </div>
        <a href={view.settingsHref} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">Edit in Settings → General</a>
      </div>
      {view.conflicts.length > 0 && <ul role="alert" className="list-disc space-y-0.5 rounded-lg border border-red-200 bg-red-50 p-3 pl-7 text-sm text-red-800">{view.conflicts.map((c) => <li key={c}>{c}</li>)}</ul>}
      {unresolved.length > 0 && (
        <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          {unresolved.length} type{unresolved.length === 1 ? " is" : "s are"} unresolved: {unresolved.slice(0, 8).map((t) => `${t.typeName} (${IDENTITY[t.identity].toLowerCase()})`).join(", ")}{unresolved.length > 8 ? ", …" : ""}. Unresolved types are not counted as evidence or requirements.
        </p>
      )}
      <p className="text-sm text-slate-700">Default requirement types: <b>{view.requirementDefault.join(", ") || "none"}</b>. {view.projectPolicies.length === 0 ? "No project overrides." : `${view.projectPolicies.length} project override${view.projectPolicies.length === 1 ? "" : "s"}:`}</p>
      {view.projectPolicies.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-6 text-sm text-slate-700">
          {view.projectPolicies.map((p) => <li key={p.projectKey}><b>{p.projectKey}</b>{p.include.length ? ` also counts ${p.include.join(", ")}` : ""}{p.exclude.length ? `, excludes ${p.exclude.join(", ")}` : ""} <span className="text-xs text-slate-500">({p.basis === "jira_project_id" ? "matched by Jira project id" : "matched by project key"})</span></li>)}
        </ul>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-xs uppercase text-slate-500"><tr><th className="px-2 py-1">Issue type</th><th className="px-2 py-1 text-right">Issues</th><th className="px-2 py-1">Identity</th><th className="px-2 py-1">Roles</th><th className="px-2 py-1">Note</th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {view.types.slice(0, 40).map((t) => (
              <tr key={t.typeName} className="align-top"><td className="px-2 py-1 font-medium text-slate-900">{t.typeName}</td><td className="px-2 py-1 text-right tabular-nums">{t.issues.toLocaleString("en-GB")}</td><td className="px-2 py-1">{IDENTITY[t.identity] ?? t.identity}</td><td className="px-2 py-1 text-xs">{t.roles.map((r) => ROLE[r] ?? r).join(", ") || "none"}</td><td className="px-2 py-1 text-xs text-amber-800">{t.warning ?? ""}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-slate-500">Policy version {view.policyVersion}.</p>
    </section>
  );
}
