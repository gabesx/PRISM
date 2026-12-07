"use client";

import { useEffect, useState } from "react";
import { classifyAc } from "@/lib/performance/personBugDefects";
import ListModal from "./ListModal";

export type DrillTarget =
  | {
      type: "quality";
      kind: "defect" | "bug";
      userId: number;
      name: string;
      /** Set only from the Quality header's expanded AC/non-AC columns — a
       *  plain Def/Bug cell omits this and shows every item of that kind.
       *  "non_ac" folds unlabelled items in too, matching the column count. */
      ac?: "ac" | "non_ac";
    }
  | { type: "confluence"; kind: "created" | "updated"; userId: number; name: string };

type QualityItem = {
  key: string;
  summary: string | null;
  priority: string | null;
  severity: string | null;
  reporter: string | null;
  assignee: string | null;
  date: string | null;
  labels: string[];
};
type PageItem = { id: string; title: string; url: string | null; date: string | null };

// Lazily fetches one person's defect/bug or Confluence-page list when a cell on
// the team dashboard is clicked, and renders it in the shared ListModal.
export default function TeamDrillDownModal({
  target,
  startDate,
  endDate,
  onClose,
}: {
  target: DrillTarget;
  startDate: string;
  endDate: string;
  onClose: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [quality, setQuality] = useState<{
    items: QualityItem[];
    jiraBase: string | null;
    acLabels: string[];
    nonAcLabels: string[];
  }>({ items: [], jiraBase: null, acLabels: [], nonAcLabels: [] });
  const [pages, setPages] = useState<PageItem[]>([]);

  useEffect(() => {
    let cancelled = false;
    const p = new URLSearchParams({ user_id: String(target.userId), start_date: startDate, kind: target.kind });
    if (endDate) p.set("end_date", endDate);
    const path =
      target.type === "quality" ? "/api/performance/quality-items" : "/api/performance/confluence-pages";
    // Defer so the effect doesn't synchronously setState (react-hooks/set-state-in-effect).
    const t = setTimeout(() => {
      setLoading(true);
      setError(null);
      void fetch(`${path}?${p}`, { cache: "no-store" })
        .then((r) => r.json())
        .then((d) => {
          if (cancelled) return;
          if (!d?.success) {
            setError(d?.message ?? "Failed to load.");
            return;
          }
          if (target.type === "quality") {
            setQuality({
              items: (d.items ?? []) as QualityItem[],
              jiraBase: d.jira_base_url ?? null,
              acLabels: (d.ac_labels ?? []) as string[],
              nonAcLabels: (d.non_ac_labels ?? []) as string[],
            });
          } else {
            setPages((d.pages ?? []) as PageItem[]);
          }
        })
        .catch(() => !cancelled && setError("Network error."))
        .finally(() => !cancelled && setLoading(false));
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [target, startDate, endDate]);

  // The AC/non-AC leaf columns count items the same way the team table does:
  // "non_ac" folds unlabelled items in, so the modal's count must match the
  // cell that opened it rather than showing every item of that kind.
  const qualityItems =
    target.type === "quality" && target.ac
      ? quality.items.filter(
          (it) => (classifyAc(it.labels, quality.acLabels, quality.nonAcLabels) === "ac") === (target.ac === "ac")
        )
      : quality.items;

  const kindLabel =
    target.type === "quality"
      ? `${target.kind === "bug" ? "Bugs" : "Defects"}${
          target.ac === "ac" ? " · AC-related" : target.ac === "non_ac" ? " · Non-AC-related" : ""
        }`
      : `pages ${target.kind}`;
  const count = target.type === "quality" ? qualityItems.length : pages.length;
  const range = `${startDate}${endDate ? ` → ${endDate}` : ""}`;

  return (
    <ListModal
      title={`${target.name} — ${kindLabel}`}
      subtitle={loading ? range : `${count} in range · ${range}`}
      onClose={onClose}
    >
      {loading ? (
        <p className="py-8 text-center text-sm text-slate-400">Loading…</p>
      ) : error ? (
        <p className="py-8 text-center text-sm text-red-600">{error}</p>
      ) : count === 0 ? (
        <p className="py-6 text-center text-sm text-slate-500">Nothing to show.</p>
      ) : target.type === "quality" ? (
        <ul className="divide-y divide-slate-100">
          {qualityItems.map((it) => (
            <li key={it.key} className="flex items-start gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  {quality.jiraBase ? (
                    <a
                      href={`${quality.jiraBase}/browse/${it.key}`}
                      target="_blank"
                      rel="noreferrer"
                      className="shrink-0 font-mono text-xs font-semibold text-blue-600 hover:underline"
                    >
                      {it.key}
                    </a>
                  ) : (
                    <span className="shrink-0 font-mono text-xs font-semibold text-slate-600">{it.key}</span>
                  )}
                  <span className="text-sm text-slate-800">{it.summary ?? "—"}</span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                  <span>Reporter: {it.reporter ?? "—"}</span>
                  <span>Assignee: {it.assignee ?? "—"}</span>
                  {it.priority && <span>Priority: {it.priority}</span>}
                  {it.severity && <span>Severity: {it.severity}</span>}
                </div>
              </div>
              {it.date && <span className="shrink-0 tabular-nums text-xs text-slate-400">{it.date}</span>}
            </li>
          ))}
        </ul>
      ) : (
        <ul className="divide-y divide-slate-100">
          {pages.map((p) => (
            <li key={p.id} className="flex items-start justify-between gap-3 py-2.5">
              {p.url ? (
                <a
                  href={p.url}
                  target="_blank"
                  rel="noreferrer"
                  className="min-w-0 flex-1 text-sm text-blue-600 hover:underline"
                >
                  {p.title}
                </a>
              ) : (
                <span className="min-w-0 flex-1 text-sm text-slate-800">{p.title}</span>
              )}
              {p.date && (
                <span className="shrink-0 tabular-nums text-xs text-slate-400">{p.date.slice(0, 10)}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </ListModal>
  );
}
