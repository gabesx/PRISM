import type { PrRow } from "@/lib/delivery/prflow/drilldown";
import type { RepoRow } from "@/lib/delivery/prflow/engine";
import { COVERAGE_LABEL, fmtDateTime, fmtHours, fmtNum } from "./shared";
import { card, EvidenceBadge, MeasuredValue, td, th } from "./ui";

// Tables for the PR & Review Flow screen. Wrapped in `relative overflow-x-auto` so a 390px screen never scrolls horizontally as a page.

const OUTCOME: Record<PrRow["outcome"], string> = { open: "Open", merged: "Merged", closed_unmerged: "Closed without merge" };

export function waitCell(r: PrRow): string {
  const f = r.firstReview;
  if (f.kind === "measured") return `${fmtHours(f.hours)} to first review`;
  if (f.kind === "awaiting") return `Awaiting review for ${fmtHours(f.hours)}`;
  if (f.kind === "draft") return "Draft";
  if (f.kind === "unreviewed") return "No review recorded";
  return "Unknown";
}

export function PrEvidenceTable({ rows, caption }: { rows: PrRow[]; caption: string }) {
  if (rows.length === 0) return <p className="text-sm text-slate-500">No pull requests match.</p>;
  return (
    <div className="relative overflow-x-auto">
      <table className="min-w-full text-left">
        <caption className="sr-only">{caption}</caption>
        <thead><tr><th scope="col" className={th}>Repository</th><th scope="col" className={th}>PR</th><th scope="col" className={th}>State</th><th scope="col" className={th}>Opened (UTC)</th><th scope="col" className={th}>Age</th><th scope="col" className={th}>Review</th><th scope="col" className={th}>Rounds</th><th scope="col" className={th}>Change size</th><th scope="col" className={th}>Author</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.repositoryId}#${r.number}`} className="border-t border-slate-100 align-top">
              <th scope="row" className={`${td} font-normal`}>{r.repository}</th>
              <td className={td}><span className="font-medium">#{r.number}</span> <span className="text-slate-500">{r.title ?? ""}</span></td>
              <td className={td}>{OUTCOME[r.outcome]}{r.draft ? " (draft)" : ""}{r.reopenedCount > 0 ? `, reopened ${r.reopenedCount}x` : ""}</td>
              <td className={td}>{fmtDateTime(r.createdAt)}</td>
              <td className={td} title={r.ageBasis === "since_ready" ? "Counted from the last ready-for-review event" : "Counted from when the PR was opened"}>{r.ageHours === null ? "-" : fmtHours(r.ageHours)}</td>
              <td className={td} title={r.firstReview.reason ?? undefined}>{waitCell(r)}{r.firstReview.kind === "unknown" || r.firstReview.kind === "unreviewed" ? <span className="block text-xs text-slate-500">{r.firstReview.reason}</span> : null}</td>
              <td className={td}>{r.iterations === null ? <span title={r.iterationsReason ?? ""}>Unknown</span> : r.iterations}</td>
              <td className={td}>{r.changeSize === null ? <span title={r.changeSizeReason ?? ""}>Unknown</span> : `${fmtNum(r.changeSize)} lines`}</td>
              <td className={td}>{r.author ?? "Not shown"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RepositoryTable({ rows }: { rows: RepoRow[] }) {
  if (rows.length === 0) return <p className="text-sm text-slate-500">No repositories in view.</p>;
  return (
    <div className="relative overflow-x-auto">
      <table className="min-w-full text-left">
        <caption className="sr-only">Repository comparison, alphabetical. Repository level only; no individuals.</caption>
        <thead><tr><th scope="col" className={th}>Repository</th><th scope="col" className={th}>Data</th><th scope="col" className={th}>Opened</th><th scope="col" className={th}>Merged</th><th scope="col" className={th}>Closed unmerged</th><th scope="col" className={th}>Open now</th><th scope="col" className={th}>First review (median)</th><th scope="col" className={th}>Open to merge (median)</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.repositoryId} className="border-t border-slate-100">
              <th scope="row" className={`${td} font-medium`}>{r.repository}</th>
              <td className={td}><span className="mr-1">{COVERAGE_LABEL[r.coverage] ?? r.coverage}</span><EvidenceBadge evidence={r.evidence} /></td>
              <td className={td}>{r.opened}</td><td className={td}>{r.merged}</td><td className={td}>{r.closedUnmerged}</td><td className={td}>{r.open}</td>
              <td className={td}><MeasuredValue m={r.firstReviewP50} fmt={fmtHours} /></td>
              <td className={td}><MeasuredValue m={r.openToMergeP50} fmt={fmtHours} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function FunnelList({ funnel }: { funnel: { opened: number; reviewed: number; notReviewed: number; reviewUnknown: number; merged: number; closedUnmerged: number; stillOpen: number } }) {
  const max = Math.max(1, funnel.opened);
  const rows: { label: string; n: number; note?: string }[] = [
    { label: "Opened in the period", n: funnel.opened },
    { label: "Reviewed (a qualifying review or comment was recorded)", n: funnel.reviewed },
    { label: "No review recorded", n: funnel.notReviewed },
    { label: "Review history unavailable (Unknown)", n: funnel.reviewUnknown, note: "Not counted as reviewed or unreviewed." },
    { label: "Merged", n: funnel.merged },
    { label: "Closed without merge", n: funnel.closedUnmerged },
    { label: "Still open", n: funnel.stillOpen },
  ];
  return (
    <ul className="space-y-1.5" aria-label="Pull request funnel">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[1fr_3rem] items-center gap-2 text-xs sm:grid-cols-[17rem_1fr_3rem]">
          <span className="text-slate-700">{r.label}{r.note ? <span className="block text-slate-500">{r.note}</span> : null}</span>
          <span className="hidden h-3 rounded bg-slate-100 sm:block" aria-hidden="true"><span className="block h-3 rounded border border-slate-600 bg-slate-400" style={{ width: `${(r.n / max) * 100}%` }} /></span>
          <span className="text-right font-medium tabular-nums text-slate-900">{r.n}</span>
        </li>
      ))}
    </ul>
  );
}

export const tableCard = card;
