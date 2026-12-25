import type { PrDetail } from "@/lib/prism/pulls/detail";
import { OVERALL_LABEL } from "@/lib/prism/pulls/checks";
import type { ExecutorChoices } from "@/lib/prism/pulls/executor";
import ExecutorPicker from "./ExecutorPicker";

const REVIEW_WORD: Record<string, string> = { approved: "Approved", changes_requested: "Requested changes", dismissed: "Review dismissed", commented: "Commented" };
const REVIEW_TONE: Record<string, string> = { approved: "text-emerald-700", changes_requested: "text-red-700", dismissed: "text-slate-500" };

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-b border-slate-200 py-3 last:border-b-0">
      <h2 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h2>
      <div className="text-sm text-slate-800">{children}</div>
    </section>
  );
}
const none = (text: string) => <p className="text-slate-500">{text}</p>;

/** The right-hand column of the Conversation tab: only what GitHub gave us, each section saying plainly when it is empty. */
export default function PrSidebar({ pr, executorChoices }: { pr: PrDetail; executorChoices?: ExecutorChoices | null }) {
  const askedOnly = pr.requestedReviewers.filter((r) => !pr.reviewers.some((v) => v.login.toLowerCase() === r.toLowerCase()));
  // Someone who has reviewed and is asked again owes a new review: their earlier verdict is history, as on GitHub.
  const askedAgain = (login: string) => pr.requestedReviewers.some((r) => r.toLowerCase() === login.toLowerCase());
  return (
    <aside aria-label="Pull request details" className="rounded-xl bg-white px-4 shadow-sm">
      <Section title="Executor (Performance user)">
        {executorChoices ? (
          <ExecutorPicker pullRequestId={pr.id} authorLogin={pr.authorLogin} current={executorChoices.current} candidates={executorChoices.candidates} />
        ) : (
          <p>{pr.executor?.name ?? <span className="text-slate-500">{pr.authorLogin ?? "Not set"} (the author)</span>}</p>
        )}
      </Section>
      <Section title="Reviewers">
        {pr.reviewers.length === 0 && askedOnly.length === 0 && pr.requestedTeams.length === 0 ? (
          none("No reviews yet")
        ) : (
          <ul className="space-y-1">
            {pr.reviewers.map((r) => (
              <li key={r.login}>
                {r.login}{" "}
                {askedAgain(r.login) ? (
                  <span className="text-slate-500">Awaiting review again (earlier: {(REVIEW_WORD[r.state] ?? r.state).toLowerCase()})</span>
                ) : (
                  <span className={REVIEW_TONE[r.state] ?? "text-slate-500"}>{REVIEW_WORD[r.state] ?? r.state}</span>
                )}
              </li>
            ))}
            {askedOnly.map((r) => (
              <li key={r}>
                {r} <span className="text-slate-500">Awaiting review</span>
              </li>
            ))}
            {pr.requestedTeams.map((t) => (
              <li key={`team-${t}`}>
                Team {t} <span className="text-slate-500">Review requested</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Assignees">{pr.assignees.length ? <ul className="space-y-1">{pr.assignees.map((a) => <li key={a}>{a}</li>)}</ul> : none("No one assigned")}</Section>
      <Section title="Labels">
        {pr.labels.length ? (
          <ul className="flex flex-wrap gap-1.5">
            {pr.labels.map((l) => (
              <li key={l.name} className="rounded-full border border-slate-200 px-2 py-0.5 text-xs">
                {l.name}
              </li>
            ))}
          </ul>
        ) : (
          none("None yet")
        )}
      </Section>
      <Section title="Milestone">{pr.milestone ? <p>{pr.milestone.title}</p> : none("No milestone")}</Section>
      <Section title="Branches">
        <p className="font-mono text-xs break-all">
          {pr.isFork && pr.headRepoFullName ? `${pr.headRepoFullName}:` : ""}
          {pr.headRef ?? "?"} → {pr.baseRef ?? "?"}
        </p>
        {pr.isFork && <p className="mt-1 text-xs text-slate-500">From a fork.</p>}
      </Section>
      <Section title="Checks">
        <p>{OVERALL_LABEL[pr.checks.overall]}</p>
        {pr.checks.total > 0 && (
          <p className="mt-1 text-xs text-slate-500">
            {pr.checks.counts.passed} passed · {pr.checks.counts.failed} failed · {pr.checks.counts.running} running · {pr.checks.counts.attention} need attention · {pr.checks.counts.skipped} skipped
          </p>
        )}
      </Section>
    </aside>
  );
}
