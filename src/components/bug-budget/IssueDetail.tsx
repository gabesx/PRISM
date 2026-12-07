"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ageBadgeColor, priorityColor, severityColor, statusColor } from "@/lib/performance/bugBudgetDomain";
import { BADGE, BADGE_BASE, apiJson, formatDay, type DetailResponse } from "./bugBudgetUi";
import { BTN, CARD } from "./DashboardParts";

const str = (v: unknown) => (v == null || v === "" ? "—" : String(v));

/** One bug/defect (Momus: /bug-budget/[id]). Reads /api/bug-budget/[key]; a confirmed-deleted issue is "not found". */
export default function IssueDetail({ issueKey }: { issueKey: string }) {
  const [settled, setSettled] = useState<{ key: string; phase: "error"; message: string } | { key: string; phase: "ready"; res: DetailResponse } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void apiJson<DetailResponse>(`/api/bug-budget/${encodeURIComponent(issueKey)}`).then((res) => {
      if (cancelled) return;
      setSettled(res.success && res.issue ? { key: issueKey, phase: "ready", res } : { key: issueKey, phase: "error", message: res.message ?? "Not found" });
    });
    return () => {
      cancelled = true;
    };
  }, [issueKey]);
  const state = settled?.key === issueKey ? settled : ({ phase: "loading" } as const);

  const back = <Link href="/bug-budget" className={BTN}>← Back to Bug Budget</Link>;
  if (state.phase === "loading") return <main className="mx-auto max-w-4xl space-y-4 px-6 py-6"><div aria-busy="true" className="h-48 animate-pulse rounded-xl bg-slate-100" /></main>;
  if (state.phase === "error") {
    return (
      <main className="mx-auto max-w-4xl space-y-4 px-6 py-6">
        {back}
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700">{state.message}</div>
      </main>
    );
  }
  const i = state.res.issue!;
  const jira = state.res.jira_browse_base ? `${state.res.jira_browse_base.replace(/\/$/, "")}/${i.jira_key}` : null;
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex gap-3 py-1.5 text-sm"><dt className="w-32 shrink-0 font-semibold text-slate-600">{label}</dt><dd className="text-slate-800">{value}</dd></div>
  );
  return (
    <main className="mx-auto max-w-4xl space-y-4 px-6 py-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {back}
        {jira && <a className={BTN} href={jira} target="_blank" rel="noopener noreferrer">Open in Jira</a>}
      </div>
      <div>
        <p className="text-sm font-semibold text-slate-500">{i.jira_key}</p>
        <h1 className="text-2xl font-semibold text-slate-900">{str(i.summary)}</h1>
      </div>
      <section className={CARD}>
        <h2 className="mb-2 font-semibold text-slate-900">Issue Details</h2>
        <dl>
          {row("Project", str(i.project))}
          {row("Issue Type", str(i.issue_type ?? i.final_issue_type))}
          {row("Status", <span className={`${BADGE_BASE} ${BADGE[statusColor(i.status)]}`}>{str(i.status)}</span>)}
          {row("Priority", <span className={`${BADGE_BASE} ${BADGE[priorityColor(i.priority)]}`}>{str(i.priority)}</span>)}
          {row("Severity", <span className={`${BADGE_BASE} ${BADGE[severityColor(i.severity_issue)]}`}>{str(i.severity_issue)}</span>)}
          {row("Assignee", i.assignee_final || "Unassigned")}
          {row("Test Assignee", str(i.tested_by))}
          {row("Reporter", str(i.reporter))}
          {row("Age", <span className={`${BADGE_BASE} ${BADGE[ageBadgeColor(i.defect_age_days)]}`}>{i.defect_age_days != null ? `${i.defect_age_days} business days` : "—"}</span>)}
          {row("Epic / Parent", str(i.epic_name ?? i.parent))}
        </dl>
        {i.labels.length > 0 && (
          <div className="mt-3">
            <h3 className="mb-1 text-sm font-semibold text-slate-600">Labels</h3>
            <div className="flex flex-wrap gap-1.5">{i.labels.map((l) => <span key={l} className={`${BADGE_BASE} ${BADGE.secondary}`}>{l}</span>)}</div>
          </div>
        )}
      </section>
      <section className={CARD}>
        <h2 className="mb-2 font-semibold text-slate-900">Timeline</h2>
        <dl>
          {row("Created", formatDay(i.created_date))}
          {row("Updated", formatDay(i.updated_at))}
          {row("Resolved", formatDay(i.resolved_date))}
          {row("Last Synced", formatDay(i.synced_at))}
        </dl>
      </section>
    </main>
  );
}
