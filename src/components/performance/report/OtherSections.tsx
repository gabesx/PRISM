"use client";

import { BUTTON, FIELD, Intro, LABEL, LinesField, TH, TextField, type SectionProps } from "./fields";
import { CRITERION_RESULTS, DECISIONS, OVERALL_STATUSES, type CriterionResult, type Decision, type OverallStatus } from "@/lib/performance/testReportSections";

export function DeviationsSection({ report, update }: SectionProps) {
  return (
    <div className="mt-4 space-y-3">
      <Intro>Where the actual testing deviated from the planned testing, and why.</Intro>
      <LinesField value={report.deviations} onChange={(deviations) => update({ deviations })} rows={6} placeholder={"Usability testing overran because it needed real users\nAccessibility testing took longer while the team learned the tools"} />
    </div>
  );
}

export const RESULT_STYLE: Record<Exclude<CriterionResult, "">, string> = {
  Met: "border-emerald-200 bg-emerald-50 text-emerald-700",
  "Partially met": "border-amber-200 bg-amber-50 text-amber-800",
  "Not met": "border-red-200 bg-red-50 text-red-600",
};

export function EvaluationSection({ report, update }: SectionProps) {
  const { exitCriteria } = report;
  const set = (next: typeof exitCriteria) => update({ exitCriteria: next });
  const patch = (i: number, change: Partial<(typeof exitCriteria)[number]>) => set(exitCriteria.map((c, j) => (j === i ? { ...c, ...change } : c)));
  return (
    <div className="mt-4 space-y-4">
      <Intro>How far the planned testing was completed, measured against the exit criteria and coverage targets in the test plan.</Intro>
      <div className="overflow-x-auto">
        <div className={`${LABEL} mb-1`}>Exit criteria</div>
        {exitCriteria.length > 0 && (
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b border-slate-200">
                <th className={TH}>Criterion</th>
                <th className={`${TH} w-40`}>Target</th>
                <th className={`${TH} w-40`}>Actual</th>
                <th className={`${TH} w-40`}>Result</th>
                <th className={TH} />
              </tr>
            </thead>
            <tbody>
              {exitCriteria.map((c, i) => (
                <tr key={i} className="border-b border-slate-100 align-top">
                  <td className="p-1">
                    <input className={FIELD} value={c.criterion} maxLength={500} placeholder="No open critical defects" onChange={(e) => patch(i, { criterion: e.target.value })} />
                  </td>
                  <td className="p-1">
                    <input className={FIELD} value={c.target} maxLength={200} placeholder="0" onChange={(e) => patch(i, { target: e.target.value })} />
                  </td>
                  <td className="p-1">
                    <input className={FIELD} value={c.actual} maxLength={200} placeholder="0" onChange={(e) => patch(i, { actual: e.target.value })} />
                  </td>
                  <td className="p-1">
                    <select
                      className={`rounded-full border px-2 py-1 text-xs font-medium ${c.result ? RESULT_STYLE[c.result] : "border-slate-200 bg-slate-50 text-slate-600"}`}
                      value={c.result}
                      onChange={(e) => patch(i, { result: e.target.value as CriterionResult })}
                    >
                      {CRITERION_RESULTS.map((r) => (
                        <option key={r} value={r}>
                          {r || "Not assessed"}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="p-1">
                    <button type="button" className={BUTTON} onClick={() => set(exitCriteria.filter((_, j) => j !== i))}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <button type="button" className={`${BUTTON} mt-2`} disabled={exitCriteria.length >= 50} onClick={() => set([...exitCriteria, { criterion: "", target: "", actual: "", result: "" }])}>
          Add exit criterion
        </button>
      </div>
      <div className="space-y-1">
        <div className={LABEL}>Evaluation notes</div>
        <LinesField value={report.evaluation} onChange={(evaluation) => update({ evaluation })} rows={6} placeholder={"Scenario testing of user-facing features was performed to the extent specified\nExploratory testing stopped early because few defects were being found"} />
      </div>
    </div>
  );
}

export function BlockersSection({ report, update }: SectionProps) {
  return (
    <div className="mt-4 space-y-3">
      <Intro>What slowed or stopped testing, and how the team worked around it.</Intro>
      <TextField value={report.blockers} onChange={(blockers) => update({ blockers })} rows={5} placeholder="e.g. testers occasionally waited for fixed features to be delivered for retest." />
    </div>
  );
}

export function DeliverablesSection({ report, update }: SectionProps) {
  return (
    <div className="mt-4 space-y-3">
      <Intro>Where the test case specifications, scripts and logs are kept.</Intro>
      <TextField value={report.deliverables} onChange={(deliverables) => update({ deliverables })} rows={4} placeholder="e.g. all test specifications and scripts (manual and automated) are archived to the shared drive." />
    </div>
  );
}

export function AssetsSection({ report, update }: SectionProps) {
  return (
    <div className="mt-4 space-y-3">
      <Intro>Test assets worth reusing in future projects, and where they are stored.</Intro>
      <LinesField value={report.assets} onChange={(assets) => update({ assets })} rows={5} placeholder={"Regression test suite with its traceability matrix\nSanitized set of customer test data"} />
    </div>
  );
}

export function LessonsSection({ report, update }: SectionProps) {
  return (
    <div className="mt-4 space-y-3">
      <Intro>What the team would keep doing, and what it would change next time.</Intro>
      <LinesField value={report.lessons} onChange={(lessons) => update({ lessons })} rows={5} placeholder={"Agree the turnaround time for fixing defects at the start of the project\nRun automated accessibility tests before usability testing"} />
    </div>
  );
}

const STATUS_STYLE: Record<Exclude<OverallStatus, "">, string> = {
  Pass: "border-emerald-200 bg-emerald-50 text-emerald-700",
  "Conditional Pass": "border-amber-200 bg-amber-50 text-amber-800",
  Fail: "border-red-200 bg-red-50 text-red-600",
};

const DECISION_STYLE: Record<Decision, string> = {
  Pending: "border-slate-200 bg-slate-50 text-slate-600",
  Approved: "border-emerald-200 bg-emerald-50 text-emerald-700",
  "Approved with conditions": "border-amber-200 bg-amber-50 text-amber-800",
  Rejected: "border-red-200 bg-red-50 text-red-600",
};

/** The overall result badge shown in the report header. */
export function StatusBadge({ status }: { status: OverallStatus }) {
  if (!status) {
    return <span className="rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500">Not set</span>;
  }
  return <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[status]}`}>{status}</span>;
}

/** 12. Sign-off & Approvals: who approved the report, plus the report's lead, date and overall result. */
export function SignoffSection({ report, update }: SectionProps) {
  const { signoffs } = report;
  const set = (next: typeof signoffs) => update({ signoffs: next });
  const patch = (i: number, change: Partial<(typeof signoffs)[number]>) => set(signoffs.map((s, j) => (j === i ? { ...s, ...change } : s)));
  return (
    <div className="mt-4 space-y-5">
      <Intro>These three also appear in the report header. Sign-off rows are typed in by whoever fills the report; they do not link to user accounts.</Intro>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="space-y-1">
          <span className={LABEL}>Test lead</span>
          <input className={FIELD} value={report.testLead} maxLength={120} onChange={(e) => update({ testLead: e.target.value })} />
        </label>
        <label className="space-y-1">
          <span className={LABEL}>Report date</span>
          <input className={FIELD} type="date" value={report.reportDate} onChange={(e) => update({ reportDate: e.target.value })} />
        </label>
        <label className="space-y-1">
          <span className={LABEL}>Overall test status</span>
          <select className={FIELD} value={report.overallStatus} onChange={(e) => update({ overallStatus: e.target.value as OverallStatus })}>
            {OVERALL_STATUSES.map((status) => (
              <option key={status} value={status}>
                {status || "Not set"}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[680px] text-sm">
          <thead>
            <tr className="border-b border-slate-200">
              <th className={TH}>Name</th>
              <th className={TH}>Role</th>
              <th className={`${TH} w-52`}>Decision</th>
              <th className={`${TH} w-44`}>Date</th>
              <th className={TH} />
            </tr>
          </thead>
          <tbody>
            {signoffs.map((s, i) => (
              <tr key={i} className="border-b border-slate-100 align-top">
                <td className="p-1">
                  <input className={FIELD} value={s.name} maxLength={120} onChange={(e) => patch(i, { name: e.target.value })} />
                </td>
                <td className="p-1">
                  <input className={FIELD} value={s.role} maxLength={120} placeholder="Product owner" onChange={(e) => patch(i, { role: e.target.value })} />
                </td>
                <td className="p-1">
                  <select className={`rounded-full border px-2 py-1 text-xs font-medium ${DECISION_STYLE[s.decision]}`} value={s.decision} onChange={(e) => patch(i, { decision: e.target.value as Decision })}>
                    {DECISIONS.map((d) => (
                      <option key={d}>{d}</option>
                    ))}
                  </select>
                </td>
                <td className="p-1">
                  <input className={FIELD} type="date" value={s.date} onChange={(e) => patch(i, { date: e.target.value })} />
                </td>
                <td className="p-1">
                  <button type="button" className={BUTTON} onClick={() => set(signoffs.filter((_, j) => j !== i))}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="button" className={`${BUTTON} mt-2`} disabled={signoffs.length >= 20} onClick={() => set([...signoffs, { name: "", role: "", decision: "Pending", date: "" }])}>
          Add approver
        </button>
      </div>
    </div>
  );
}
