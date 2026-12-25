import type { PrDetail } from "@/lib/prism/pulls/detail";
import Markdown from "../../Markdown";
import { timeAgo } from "@/lib/prism/time";
import { REVIEW_LABEL } from "../format";

/** GitHub's own description and metadata, as written there. Nothing on this page is generated or summarised by PRISM. */
export default function SummaryView({ pr, now }: { pr: PrDetail; now: number }) {
  const rows: [string, React.ReactNode][] = [
    ["Repository", pr.repository],
    ["Branches", <span key="b" className="font-mono text-xs">{pr.isFork && pr.headRepoFullName ? `${pr.headRepoFullName}:` : ""}{pr.headRef ?? "?"} → {pr.baseRef ?? "?"}</span>],
    ["Files changed", pr.changedFiles ?? "Not reported"],
    ["Lines", pr.additions !== null || pr.deletions !== null ? <span key="l"><span className="text-emerald-700">+{pr.additions ?? 0}</span> <span className="text-red-700">−{pr.deletions ?? 0}</span></span> : "Not reported"],
    ["Commits", pr.commitCount ?? "Not reported"],
    ["Comments", pr.commentCount ?? "Not reported"],
    ["Reviews (what reviewers did)", REVIEW_LABEL[pr.reviewState] ?? "No review"],
    ["GitHub's review decision", pr.reviewDecision ? pr.reviewDecision.replace(/_/g, " ").toLowerCase() : "None reported (no branch rule asks for one)"],
    ["Opened", `${timeAgo(pr.createdAt, now)} (${new Date(pr.createdAt).toUTCString()})`],
    ["Last updated on GitHub", timeAgo(pr.updatedAt, now)],
    ...(pr.mergedAt ? ([["Merged", `${timeAgo(pr.mergedAt, now)}${pr.mergedBy ? ` by ${pr.mergedBy}` : ""}`]] as [string, React.ReactNode][]) : pr.closedAt ? ([["Closed", timeAgo(pr.closedAt, now)]] as [string, React.ReactNode][]) : []),
  ];
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <section aria-label="Description" className="rounded-xl bg-white p-4 shadow-sm">
        <h2 className="mb-2 text-sm font-semibold text-slate-800">Description</h2>
        {pr.body ? <Markdown>{pr.body}</Markdown> : <p className="text-sm italic text-slate-500">No description provided.</p>}
      </section>
      <section aria-label="Details" className="rounded-xl bg-white p-4 shadow-sm">
        <h2 className="mb-2 text-sm font-semibold text-slate-800">Details</h2>
        <dl className="space-y-2 text-sm">
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs text-slate-500">{k}</dt>
              <dd className="text-slate-800 break-words">{v}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
