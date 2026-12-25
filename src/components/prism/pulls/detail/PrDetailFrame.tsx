import Link from "next/link";
import { ChevronLeft, ExternalLink, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from "lucide-react";
import type { PrDetail } from "@/lib/prism/pulls/detail";
import { VIEW_PATHS, VIEW_TITLES, viewForFrom } from "@/lib/prism/pulls/http";
import { tabHref } from "@/lib/prism/pulls/links";
import { timeAgo } from "@/lib/prism/time";
import { stateLabel } from "../format";
import { RefreshButton, SeenMarker } from "./PageActions";

// The frame of every pull request page: breadcrumb back to the view it was opened from, the header (title, number, state, who, branches), the tab bar.
// `from` is reduced to one of four known values before it is used for anything; an unknown value is the plain list.

export type TabKey = "conversation" | "summary" | "commits" | "checks" | "files";
const TABS: { key: TabKey; label: string }[] = [
  { key: "conversation", label: "Conversation" },
  { key: "summary", label: "Summary" },
  { key: "commits", label: "Commits" },
  { key: "checks", label: "Checks" },
  { key: "files", label: "Files changed" },
];

const STATE_STYLE = { merged: "bg-violet-100 text-violet-800", closed: "bg-red-100 text-red-800", draft: "bg-slate-200 text-slate-700", open: "bg-emerald-100 text-emerald-800" } as const;

export default function PrDetailFrame({ pr, active, from, now, children }: { pr: PrDetail; active: TabKey; from: string | null | undefined; now: number; children: React.ReactNode }) {
  const view = viewForFrom(from);
  const label = stateLabel(pr.state, pr.isDraft);
  const tone = pr.state === "merged" ? "merged" : pr.state === "closed" ? "closed" : pr.isDraft ? "draft" : "open";
  const Icon = pr.state === "merged" ? GitMerge : pr.state === "closed" ? GitPullRequestClosed : pr.isDraft ? GitPullRequestDraft : GitPullRequest;
  const what = pr.state === "merged" ? `merged ${timeAgo(pr.mergedAt, now)}${pr.mergedBy ? ` by ${pr.mergedBy}` : ""}` : pr.state === "closed" ? `closed ${timeAgo(pr.closedAt, now)}` : `opened ${timeAgo(pr.createdAt, now)}`;
  return (
    <div className="space-y-4">
      <SeenMarker pullRequestId={pr.id} updatedAt={pr.updatedAt} />
      <nav aria-label="Breadcrumb" className="text-sm text-slate-500">
        <ol className="flex flex-wrap items-center gap-1.5">
          <li>
            <Link href={VIEW_PATHS[view]} className="inline-flex items-center gap-1 rounded text-indigo-700 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
              <ChevronLeft size={14} aria-hidden="true" />
              {VIEW_TITLES[view]}
            </Link>
          </li>
          <li aria-hidden="true">›</li>
          <li aria-current="page" className="text-slate-700">
            {pr.repository} #{pr.number}
          </li>
        </ol>
      </nav>

      <header className="space-y-2">
        <h1 className="text-xl font-semibold text-slate-900 break-words">
          {pr.title} <span className="font-normal text-slate-500">#{pr.number}</span>
        </h1>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-slate-600">
          <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${STATE_STYLE[tone]}`}>
            <Icon size={14} aria-hidden="true" />
            {label}
          </span>
          <span>
            {pr.authorLogin ?? "A deleted account"}
            {pr.authorIsBot ? " (bot)" : ""} {what}
          </span>
          <span title="GitHub author / the person who did the work (set in the dashboard; the author when nobody is set)">
            by {pr.authorLogin ?? "?"} / <span className="font-medium text-slate-800">{pr.executor?.name ?? pr.authorLogin ?? "?"}</span>
          </span>
          <span className="font-mono text-xs">
            {pr.isFork && pr.headRepoFullName ? `${pr.headRepoFullName}:` : ""}
            {pr.headRef ?? "?"} → {pr.baseRef ?? "?"}
          </span>
          {pr.url && (
            <a href={pr.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded text-indigo-700 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
              View on GitHub <ExternalLink size={13} aria-hidden="true" />
            </a>
          )}
        </div>
      </header>

      <nav aria-label="Pull request" className="border-b border-slate-200">
        <ul className="flex gap-1 overflow-x-auto">
          {TABS.map((t) => (
            <li key={t.key}>
              <Link
                href={tabHref(pr.id, t.key, from)}
                aria-current={active === t.key ? "page" : undefined}
                className={`block whitespace-nowrap border-b-2 px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${active === t.key ? "border-indigo-600 font-medium text-slate-900" : "border-transparent text-slate-600 hover:text-slate-900"}`}
              >
                {t.label}
                {t.key === "commits" && pr.commitCount !== null ? <span className="ml-1.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-xs text-slate-700">{pr.commitCount}</span> : null}
                {t.key === "files" && pr.changedFiles !== null ? <span className="ml-1.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-xs text-slate-700">{pr.changedFiles}</span> : null}
                {t.key === "conversation" && pr.commentCount !== null ? <span className="ml-1.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-xs text-slate-700">{pr.commentCount}</span> : null}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <div>{children}</div>
      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
        <p>Read-only copy of GitHub, refreshed {timeAgo(pr.syncedAt, now)}.</p>
        <RefreshButton pullRequestId={pr.id} syncedAt={pr.syncedAt} />
      </div>
    </div>
  );
}
