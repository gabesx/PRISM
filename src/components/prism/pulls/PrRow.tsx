import Link from "next/link";
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, MessageSquare } from "lucide-react";
import { fromForView } from "@/lib/prism/pulls/http";
import type { ListView, PrListItem } from "@/lib/prism/pulls/list";
import { timeAgo } from "@/lib/prism/time";
import { checkLabel, REVIEW_LABEL, stateLabel } from "./format";

const TONE = { good: "bg-emerald-50 text-emerald-800", bad: "bg-red-50 text-red-800", wait: "bg-amber-50 text-amber-800", none: "bg-slate-100 text-slate-600" } as const;
const REVIEW_TONE: Record<string, string> = { approved: "bg-emerald-50 text-emerald-800", changes_requested: "bg-red-50 text-red-800", commented: "bg-slate-100 text-slate-700", none: "bg-slate-100 text-slate-500" };

function StateIcon({ item }: { item: PrListItem }) {
  const label = stateLabel(item.state, item.isDraft);
  const cls = item.state === "merged" ? "text-violet-600" : item.state === "closed" ? "text-red-600" : item.isDraft ? "text-slate-500" : "text-emerald-600";
  const Icon = item.state === "merged" ? GitMerge : item.state === "closed" ? GitPullRequestClosed : item.isDraft ? GitPullRequestDraft : GitPullRequest;
  return (
    <span title={label} className={`mt-0.5 shrink-0 ${cls}`}>
      <Icon size={18} aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </span>
  );
}

export default function PrRow({ item, view, now }: { item: PrListItem; view: ListView; now: number }) {
  const check = checkLabel(item.checkState, item.checkTotal, item.checkPartial);
  const happened = item.state === "merged" ? `merged ${timeAgo(item.mergedAt, now)}` : item.state === "closed" ? `closed ${timeAgo(item.closedAt, now)}` : `opened ${timeAgo(item.createdAt, now)}`;
  return (
    <li className="flex items-start gap-3 px-4 py-3 hover:bg-slate-50">
      <StateIcon item={item} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link href={`/prism/pull-requests/${item.id}?from=${fromForView(view)}`} className="font-medium text-slate-900 hover:text-indigo-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded">
            {item.title}
          </Link>
          {item.unseen && (
            <span className="inline-flex items-center gap-1 text-xs text-slate-600">
              <span aria-hidden="true" className="h-2 w-2 rounded-full bg-indigo-600" />
              Updated since you opened it
            </span>
          )}
          {item.isDraft && item.state === "open" && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">Draft</span>}
          {item.labels.map((l) => (
            <span key={l.name} className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-xs text-slate-700">
              {l.name}
            </span>
          ))}
        </div>
        <p className="mt-0.5 text-xs text-slate-500">
          #{item.number} · {item.repository} · {happened}
          {item.authorLogin ? ` by ${item.authorLogin} / ${item.executorName ?? item.authorLogin}` : item.executorName ? ` by ? / ${item.executorName}` : ""} · updated <time dateTime={item.updatedAt}>{timeAgo(item.updatedAt, now)}</time>
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
          <span className={`rounded-full px-2 py-0.5 ${REVIEW_TONE[item.reviewState] ?? REVIEW_TONE.none}`}>{REVIEW_LABEL[item.reviewState] ?? REVIEW_LABEL.none}</span>
          <span className={`rounded-full px-2 py-0.5 ${TONE[check.tone]}`}>{check.label}</span>
          {item.requestedReviewers.length > 0 && <span className="text-slate-500">Review requested from {item.requestedReviewers.join(", ")}</span>}
          {item.requestedTeams.length > 0 && <span className="text-slate-500">Team: {item.requestedTeams.join(", ")}</span>}
        </div>
      </div>
      <span className="flex shrink-0 items-center gap-1 text-sm text-slate-500" title={`${item.commentCount ?? 0} comments`}>
        <MessageSquare size={14} aria-hidden="true" />
        <span aria-label={`${item.commentCount ?? 0} comments`}>{item.commentCount ?? 0}</span>
      </span>
    </li>
  );
}
