"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp, Inbox } from "lucide-react";
import type { TaskRow } from "./types";
import { Avatar, DashboardCard, EmptyState } from "./ui";

const PREVIEW_LIMIT = 8;

function statusPill(status: string): string {
  const n = status.toLowerCase();
  if (n.includes("merged")) return "bg-violet-50 text-violet-700 ring-violet-200/80";
  if (n.includes("closed") || n.includes("done")) return "bg-emerald-50 text-emerald-700 ring-emerald-200/80";
  if (n.includes("open") || n.includes("opened")) return "bg-blue-50 text-blue-700 ring-blue-200/80";
  if (n.includes("draft")) return "bg-slate-100 text-slate-600 ring-slate-200/80";
  if (n.includes("progress") || n.includes("doing")) return "bg-amber-50 text-amber-700 ring-amber-200/80";
  if (n.includes("review")) return "bg-sky-50 text-sky-700 ring-sky-200/80";
  return "bg-slate-100 text-slate-600 ring-slate-200/80";
}

function shortDate(dateLike: string): string {
  const date = new Date(dateLike);
  if (Number.isNaN(date.getTime())) return dateLike;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function TaskSummaryTable({
  title,
  subtitle,
  items,
  emptyTitle,
  emptyDescription,
}: {
  title: string;
  subtitle?: string;
  items: TaskRow[];
  emptyTitle?: string;
  emptyDescription?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? items : items.slice(0, PREVIEW_LIMIT);
  const hasMore = items.length > PREVIEW_LIMIT;

  return (
    <DashboardCard
      title={title}
      subtitle={subtitle}
      className="min-h-0"
      action={
        hasMore ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-blue-600 transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] hover:bg-blue-50 hover:text-blue-700 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            {expanded ? (
              <>
                Show less <ChevronUp className="h-3.5 w-3.5" />
              </>
            ) : (
              <>
                View all ({items.length}) <ChevronDown className="h-3.5 w-3.5" />
              </>
            )}
          </button>
        ) : null
      }
    >
      {items.length === 0 ? (
        <EmptyState
          icon={Inbox}
          title={emptyTitle ?? "Nothing here yet"}
          description={emptyDescription ?? "Items will show up once work is completed in this period."}
        />
      ) : (
        <div className={`-mx-1 overflow-auto ${expanded ? "max-h-[420px]" : "max-h-[300px]"}`}>
          <table className="min-w-full text-sm">
            <thead className="sticky top-0 z-10 bg-white text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 pb-2 text-left">Title</th>
                <th className="px-3 pb-2 text-left">Status</th>
                <th className="px-3 pb-2 text-left">Assignee</th>
                <th className="px-3 pb-2 text-right">Updated</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((t, i) => (
                <tr
                  key={t.id}
                  className={`border-t border-slate-100 transition-colors hover:bg-blue-50/50 ${i % 2 === 1 ? "bg-slate-50/40" : ""}`}
                >
                  <td className="max-w-[220px] truncate px-3 py-2.5 font-medium text-slate-800">
                    {t.url ? (
                      <a href={t.url} target="_blank" rel="noreferrer" className="hover:text-blue-600" title={t.title}>
                        {t.title}
                      </a>
                    ) : (
                      <span title={t.title}>{t.title}</span>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${statusPill(t.status)}`}>
                      {t.status}
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    <span className="inline-flex items-center gap-1.5 text-slate-600">
                      <Avatar name={t.assignee} size="xs" />
                      <span className="max-w-[110px] truncate">{t.assignee}</span>
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right text-slate-500">{shortDate(t.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </DashboardCard>
  );
}
