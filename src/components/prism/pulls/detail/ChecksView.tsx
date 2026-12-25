import { CheckCircle2, CircleDashed, Clock, MinusCircle, XCircle, AlertTriangle } from "lucide-react";
import { OVERALL_LABEL, type CheckCategory, type ChecksSummary } from "@/lib/prism/pulls/checks";

// The checks of the head commit. The headline never says "passed" unless every reported check finished well and the list is known to be complete.
const OVERALL_TONE = { passed: "border-emerald-200 bg-emerald-50 text-emerald-900", failed: "border-red-200 bg-red-50 text-red-900", running: "border-amber-200 bg-amber-50 text-amber-900", attention: "border-amber-200 bg-amber-50 text-amber-900", incomplete: "border-amber-200 bg-amber-50 text-amber-900", none: "border-slate-200 bg-white text-slate-700" } as const;
const CAT: Record<CheckCategory, { label: string; icon: typeof CheckCircle2; tone: string }> = {
  failed: { label: "Failed", icon: XCircle, tone: "text-red-600" },
  running: { label: "Running or queued", icon: Clock, tone: "text-amber-600" },
  attention: { label: "Needs attention", icon: AlertTriangle, tone: "text-amber-600" },
  passed: { label: "Passed", icon: CheckCircle2, tone: "text-emerald-600" },
  skipped: { label: "Skipped or neutral", icon: MinusCircle, tone: "text-slate-500" },
};
const duration = (s: number | null) => (s === null ? "" : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);
const WORD: Record<string, string> = { success: "Successful", failure: "Failed", timed_out: "Timed out", error: "Errored", cancelled: "Cancelled", skipped: "Skipped", neutral: "Neutral", action_required: "Action required", stale: "Stale", startup_failure: "Failed to start" };

export default function ChecksView({ summary, headSha }: { summary: ChecksSummary; headSha: string | null }) {
  return (
    <div className="space-y-4">
      <div role="status" className={`rounded-xl border p-4 text-sm ${OVERALL_TONE[summary.overall]}`}>
        <p className="font-medium">{OVERALL_LABEL[summary.overall]}</p>
        {headSha && <p className="mt-0.5 text-xs opacity-80">For commit <span className="font-mono">{headSha.slice(0, 7)}</span>, the latest commit of the pull request.</p>}
        {summary.partial && <p className="mt-1 text-xs">GitHub reported more checks than PRISM reads (the first 100), so this list is incomplete.</p>}
      </div>
      {summary.total === 0 ? (
        <p className="rounded-xl bg-white p-6 text-center text-sm text-slate-500 shadow-sm">No check runs or commit statuses have been reported for this commit.</p>
      ) : (
        <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl bg-white shadow-sm">
          {summary.items.map((c, i) => {
            const k = CAT[c.category];
            const Icon = k.icon ?? CircleDashed;
            return (
              <li key={`${c.kind}-${c.name}-${i}`} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <span title={k.label} className={k.tone}>
                  <Icon size={18} aria-hidden="true" />
                  <span className="sr-only">{k.label}</span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="font-medium text-slate-900 break-words">{c.name}</span>
                  <span className="ml-2 text-xs text-slate-500">
                    {c.category === "running" ? (c.status === "in_progress" ? "In progress" : "Queued") : (c.conclusion && WORD[c.conclusion]) || (c.conclusion ?? "")}
                    {c.kind === "status" ? " · commit status" : ""}
                    {duration(c.durationSeconds) ? ` · ${duration(c.durationSeconds)}` : ""}
                  </span>
                </span>
                {c.detailsUrl && (
                  <a href={c.detailsUrl} target="_blank" rel="noopener noreferrer" className="shrink-0 rounded text-xs text-indigo-700 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
                    Details
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-xs text-slate-500">PRISM cannot tell which checks GitHub requires for merging, so it does not say that required checks passed.</p>
    </div>
  );
}
