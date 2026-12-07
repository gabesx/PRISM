import { ratio, unknown, type Measured, type QualityEvidence } from "../types";
import type { Definition, RequirementRow } from "./engine";
import type { TcmsApiFailure } from "@/lib/integrations/tcms/types";

// TCMS test evidence for the Test Coverage page. PURE: raw TCMS rows in, summaries out. No network, database, clock or randomness.
//
// Source of truth, per question (validated against the real TCMS data, see docs/quality/tcms-coverage-integration-review.md):
//   requirements and defects        Jira (unchanged);
//   which test cases exist          TCMS test cases. A "deprecated" LABEL is only shown, never used to exclude: te-tcms has no deprecated status, and the
//                                   labelled cases are in fact run (see the review report), so excluding them would drop real evidence on a guess;
//   which requirement a case tests  the Jira key a person typed on the TCMS test case (`jiraKey`). It is free text (a key, a browse URL or a list), so keys are
//                                   READ out of it by a fixed pattern, never guessed: a case with no readable key links to nothing. A case linked to an Epic does
//                                   NOT cover the Epic's stories: that would be an invented relationship;
//   what happened when it ran       the case's LATEST RESULT across TCMS test runs. A run with a case still untested or in progress is not a result, so it never
//                                   hides an earlier pass or failure; the same case in several runs is counted once.
// Nothing here changes Jira's own design or execution coverage: this is a second, separately labelled source with its own denominator.

export const RESULT_STATUSES = ["passed", "failed", "blocked", "skipped", "retest"] as const;
export type ResultStatus = (typeof RESULT_STATUSES)[number] | "other";
const RESULT_SET: ReadonlySet<string> = new Set(RESULT_STATUSES);
/** Run-case statuses that are not a result yet: the case was planned or is being run. */
const NOT_A_RESULT: ReadonlySet<string> = new Set(["untested", "in_progress", "pending"]);

/** Runs in these states carry no usable results (never started, or abandoned). */
const RUN_STATES_WITH_RESULTS: ReadonlySet<string> = new Set(["completed", "in_progress", "paused"]);
/** A deterministic ceiling on how many run details one snapshot reads (one request each: te-tcms has no bulk endpoint). */
export const MAX_RUNS_READ = 300;
const canCarryResults = (r: RawRun): boolean => !r.deletedAt && RUN_STATES_WITH_RESULTS.has(r.status);

/** The runs whose detail is worth one request each: those that can hold results, newest first, at most MAX_RUNS_READ. */
export function selectRunsToRead(runList: RawRun[]): RawRun[] {
  return runList.filter(canCarryResults).sort((a, b) => instantMs(runInstant(b)) - instantMs(runInstant(a)) || b.id - a.id).slice(0, MAX_RUNS_READ);
}

export type RawCase = { id: number; jiraKey: string | null; labels: string | null };
export type RawRun = { id: number; status: string; deletedAt?: string | null; startedAt?: string | null; completedAt?: string | null; updatedAt?: string | null; createdAt?: string | null };
export type RawRunDetail = RawRun & { cases: { testCaseId: number; status: string }[] };

export type LatestResult = { status: ResultStatus; runId: number; at: string | null };
/** One TCMS test case that names at least one Jira issue. Cases that name none are only counted (see Progress), never stored per case. */
export type LinkedCase = { id: number; keys: string[]; labelledDeprecated: boolean; latest: LatestResult | null };

export type Progress = {
  /** Every test case TCMS lists (one entry per id). */
  cases: number;
  /** Of those, how many carry a label naming them deprecated. Counted, not excluded: see the header. */
  labelledDeprecated: number;
  /** Cases whose latest result exists, split by that result. */
  latest: Record<ResultStatus, number>;
  /** Results recorded for cases TCMS no longer lists. Counted nowhere else. */
  unlistedResults: number;
};
export type RunWindow = { total: number; read: number; notUsable: number; unreadable: number; firstAt: string | null; lastAt: string | null };

export type TcmsEvidenceSnapshot = {
  fetchedAt: string;
  linked: LinkedCase[];
  progress: Progress;
  /** Jira project keys named by any TCMS test case: the only projects TCMS can speak for. */
  projects: string[];
  /** Cases with text in the Jira key field from which no issue key could be read. */
  unreadableLinks: number;
  runs: RunWindow | null;
  /** Plain-language reasons the data is incomplete. Empty = complete. */
  partial: string[];
};

// ---------- reading the Jira key field ----------

// Not part of a longer token: "PRE-OD-12", "CVE-2024-1234" and "OD-12-34" are not Jira keys. A URL or a list separator on either side is fine.
const KEY_PATTERN = /(?<![A-Za-z0-9_-])[A-Z][A-Z0-9]{1,9}-\d{1,7}(?![A-Za-z0-9_]|-\d)/g;

/** Issue keys named in a free-text field: a key, a browse URL, or a list. Distinct, in order of appearance. Upper-case keys only (Jira's own form). */
export function readIssueKeys(text: string | null | undefined): string[] {
  if (typeof text !== "string" || text.length === 0 || text.length > 2000) return [];
  return [...new Set(text.match(KEY_PATTERN) ?? [])];
}

/** True when a label names the case deprecated. INFORMATION ONLY: nothing is excluded because of it. */
export const isDeprecated = (labels: string | null | undefined): boolean => typeof labels === "string" && /(^|[;,\s])[\w-]*deprecated[\w-]*($|[;,\s])/i.test(labels);

const resultOf = (status: string): ResultStatus | null => (RESULT_SET.has(status) ? (status as ResultStatus) : NOT_A_RESULT.has(status) ? null : "other");

/** The instant a run's results are dated by: when it finished; for a run still going (in progress or paused) its last update, because results are entered after it started; else start, else creation. */
const runInstant = (r: RawRun): string | null => r.completedAt ?? r.updatedAt ?? r.startedAt ?? r.createdAt ?? null;
const instantMs = (iso: string | null): number => (iso && !Number.isNaN(Date.parse(iso)) ? Date.parse(iso) : -Infinity);

/** Later run wins; the run id breaks a tie (ids only grow). */
const later = (a: { at: string | null; runId: number }, b: { at: string | null; runId: number }): boolean => instantMs(a.at) > instantMs(b.at) || (instantMs(a.at) === instantMs(b.at) && a.runId > b.runId);

const emptyLatest = (): Record<ResultStatus, number> => ({ passed: 0, failed: 0, blocked: 0, skipped: 0, retest: 0, other: 0 });

/**
 * Build the snapshot from TCMS's lists. `details` holds the runs whose detail was read; `unreadable` is how many reads failed (so the snapshot says it is
 * partial instead of treating a missing run as "nothing happened"). `runList` null = the run list itself could not be read (execution unknown).
 */
export function buildEvidence(input: { cases: RawCase[]; runList: RawRun[] | null; details: RawRunDetail[]; unreadable: number; /** The total TCMS says it holds (paginated list), when it said. */ runsTotal?: number | null; now: Date }): TcmsEvidenceSnapshot {
  const partial: string[] = [];
  const latestByCase = new Map<number, LatestResult>();
  let notUsable = 0;
  const times: string[] = [];
  for (const run of input.details) {
    if (!canCarryResults(run)) { notUsable++; continue; }
    const at = runInstant(run);
    if (at) times.push(at);
    for (const c of run.cases ?? []) {
      const status = resultOf(c.status);
      if (status === null) continue; // planned or running: not a result, and never hides an earlier one
      const cur = latestByCase.get(c.testCaseId);
      if (!cur || later({ at, runId: run.id }, cur)) latestByCase.set(c.testCaseId, { status, runId: run.id, at });
    }
  }

  const known = new Set<number>();
  const progress: Progress = { cases: 0, labelledDeprecated: 0, latest: emptyLatest(), unlistedResults: 0 };
  const linked: LinkedCase[] = [];
  const projects = new Set<string>();
  let unreadableLinks = 0;
  for (const c of input.cases) {
    if (known.has(c.id)) continue; // a case listed twice is one case
    known.add(c.id);
    const labelledDeprecated = isDeprecated(c.labels);
    const keys = readIssueKeys(c.jiraKey);
    if (keys.length === 0 && typeof c.jiraKey === "string" && c.jiraKey.trim() !== "") unreadableLinks++;
    for (const k of keys) projects.add(k.slice(0, k.lastIndexOf("-")));
    const latest = latestByCase.get(c.id) ?? null;
    progress.cases++;
    if (labelledDeprecated) progress.labelledDeprecated++;
    if (latest) progress.latest[latest.status]++;
    if (keys.length > 0) linked.push({ id: c.id, keys, labelledDeprecated, latest });
  }
  for (const id of latestByCase.keys()) if (!known.has(id)) progress.unlistedResults++;
  linked.sort((a, b) => a.id - b.id);

  let runs: RunWindow | null = null;
  if (input.runList === null) partial.push("The list of test runs could not be read, so no execution result is known.");
  else {
    const candidates = input.runList.filter(canCarryResults).length;
    if (candidates > 0 && input.details.length === 0) {
      // Every run that could hold results failed to read: execution is UNKNOWN, not "nothing was executed".
      partial.push(`None of the ${candidates} test run${candidates === 1 ? "" : "s"} with results could be read, so no execution result is known.`);
    } else {
      const sorted = times.sort((a, b) => instantMs(a) - instantMs(b));
      runs = { total: input.runsTotal ?? input.runList.length, read: input.details.length - notUsable, notUsable: input.runList.length - candidates, unreadable: input.unreadable, firstAt: sorted[0] ?? null, lastAt: sorted[sorted.length - 1] ?? null };
      if (input.unreadable > 0) partial.push(`${input.unreadable} of ${candidates} test run${candidates === 1 ? "" : "s"} with results could not be read, so some results may be missing.`);
      const capped = candidates - input.details.length - input.unreadable;
      if (capped > 0) partial.push(`TCMS holds ${candidates} test runs with results; only the newest ${MAX_RUNS_READ} were read, so older results are missing.`);
    }
    if (input.runsTotal != null && input.runList.length < input.runsTotal) partial.push(`TCMS reports ${input.runsTotal} test runs but only ${input.runList.length} could be listed, so some results may be missing.`);
  }
  if (unreadableLinks > 0) partial.push(`${unreadableLinks} test case${unreadableLinks === 1 ? " has" : "s have"} text in the Jira key field with no readable issue key; they are linked to nothing.`);

  return { fetchedAt: input.now.toISOString(), linked, progress, projects: [...projects].sort(), unreadableLinks, runs, partial };
}

// ---------- requirement analysis (viewer-scoped) ----------

export const OUTCOMES = ["no_case", "not_executed", "partly_passed", "failed", "passed"] as const;
export type Outcome = (typeof OUTCOMES)[number];
export const OUTCOME_LABEL: Record<Outcome, string> = { no_case: "No TCMS test case", not_executed: "Not executed", partly_passed: "Passed so far, not all run", failed: "Has a failed test", passed: "All linked tests passed" };

export type TcmsRequirementRow = {
  key: string; summary: string | null; projectKey: string | null; status: string | null; squad: string | null; assigneeName: string | null;
  /** TCMS test cases naming this requirement (a deprecated label is shown, not excluded). */
  cases: number; labelledDeprecated: number;
  passed: number; failed: number; otherResult: number; noResult: number;
  /** False when no run result could be read: the outcome of a linked requirement is then not known, and `outcome` must not be read as "not executed". */
  executionKnown: boolean;
  outcome: Outcome;
};

export type TcmsRequirementSummary = {
  state: "ok" | "unknown"; reason: string | null;
  /** Jira projects TCMS has test cases for, limited to projects of requirements the viewer can see. */
  tcmsProjects: string[];
  /** Eligible requirements the viewer can see, in those projects: the denominator. */
  inReach: number;
  /** Eligible requirements in other projects: TCMS cannot speak for them, so they are left out of every rate (never counted as untested). */
  outOfReach: number;
  withCase: number | null; design: Measured<number>;
  executed: number | null; execution: Measured<number>;
  outcomes: Record<Outcome, number> | null;
  /** Requirements with at least one linked case that carries a deprecated label (counted as linked). */
  withDeprecatedLabel: number;
  executionKnown: boolean;
  evidence: QualityEvidence;
};

const projectOf = (key: string): string => key.slice(0, key.lastIndexOf("-"));

export function analyseTcmsRequirements(rows: Pick<RequirementRow, "key" | "summary" | "projectKey" | "status" | "squad" | "assigneeName">[], snap: Pick<TcmsEvidenceSnapshot, "linked" | "projects" | "partial" | "runs">): { summary: TcmsRequirementSummary; rows: TcmsRequirementRow[] } {
  const reach = new Set(snap.projects);
  const wanted = new Set(rows.map((r) => r.key));
  // casesOf: requirement key -> distinct linked cases. A case naming a requirement twice counts once for it.
  const casesOf = new Map<string, Map<number, LinkedCase>>();
  for (const c of snap.linked) for (const k of c.keys) {
    if (!wanted.has(k)) continue;
    const m = casesOf.get(k) ?? new Map<number, LinkedCase>();
    m.set(c.id, c);
    casesOf.set(k, m);
  }
  const inReachRows = rows.filter((r) => reach.has(r.projectKey ?? projectOf(r.key)));
  const executionKnown = snap.runs !== null;
  const out: TcmsRequirementRow[] = inReachRows.map((r) => {
    const active = [...(casesOf.get(r.key)?.values() ?? [])];
    const passed = active.filter((c) => c.latest?.status === "passed").length;
    const failed = active.filter((c) => c.latest?.status === "failed").length;
    const otherResult = active.filter((c) => c.latest && c.latest.status !== "passed" && c.latest.status !== "failed").length;
    const noResult = active.length - passed - failed - otherResult;
    const outcome: Outcome = active.length === 0 ? "no_case" : failed > 0 ? "failed" : passed === active.length ? "passed" : passed > 0 ? "partly_passed" : "not_executed";
    return { key: r.key, summary: r.summary, projectKey: r.projectKey, status: r.status, squad: r.squad, assigneeName: r.assigneeName, cases: active.length, labelledDeprecated: active.filter((c) => c.labelledDeprecated).length, passed, failed, otherResult, noResult, executionKnown, outcome };
  }).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  const n = out.length;
  const outOfReach = rows.length - n;
  // Only projects of requirements this viewer can see are named: TCMS's full project list is not theirs to learn.
  const visibleProjects = new Set(rows.map((r) => r.projectKey ?? projectOf(r.key)));
  const base = { tcmsProjects: snap.projects.filter((p) => visibleProjects.has(p)), inReach: n, outOfReach, withDeprecatedLabel: out.filter((r) => r.labelledDeprecated > 0).length, executionKnown };
  const none = (reason: string): TcmsRequirementSummary => ({ state: "unknown", reason, ...base, withCase: null, design: unknown(reason), executed: null, execution: unknown(reason), outcomes: null, evidence: "unavailable" });
  if (rows.length === 0) return { summary: none("There are no eligible requirements in this view."), rows: [] };
  if (snap.projects.length === 0) return { summary: none("No TCMS test case names a Jira issue, so TCMS cannot be matched to requirements."), rows: [] };
  if (n === 0) return { summary: none(`TCMS has no test case for the project${visibleProjects.size === 1 ? "" : "s"} of the ${rows.length} eligible requirement${rows.length === 1 ? "" : "s"} in this view, so nothing can be said about ${rows.length === 1 ? "it" : "them"} from TCMS.`), rows: [] };

  const withCase = out.filter((r) => r.cases > 0).length;
  // Incomplete when the snapshot is partial: a missing run can only make execution look smaller.
  const evidence: QualityEvidence = snap.partial.length > 0 ? "incomplete" : "observed";
  if (!executionKnown) {
    // Test cases are known but no run result could be read: execution is UNKNOWN. Saying 0 executed would present an outage as a measurement.
    const why = "No test run result could be read from TCMS, so whether the linked tests ran is not known.";
    return { summary: { state: "ok", reason: null, ...base, withCase, design: ratio(withCase, n, "TCMS design coverage"), executed: null, execution: unknown(why), outcomes: null, evidence }, rows: out };
  }
  const outcomes = Object.fromEntries(OUTCOMES.map((o) => [o, out.filter((r) => r.outcome === o).length])) as Record<Outcome, number>;
  const executed = out.filter((r) => r.passed + r.failed > 0).length;
  return { summary: { state: "ok", reason: null, ...base, withCase, design: ratio(withCase, n, "TCMS design coverage"), executed, execution: ratio(executed, n, "TCMS execution coverage"), outcomes, evidence }, rows: out };
}

// ---------- execution progress (not requirement coverage) ----------

export type TcmsProgress = {
  state: "ok" | "restricted" | "unknown"; reason: string | null;
  cases: number | null; labelledDeprecated: number | null;
  withResult: number | null; executed: number | null;
  latest: Record<ResultStatus, number> | null;
  notRun: number | null;
  /** Test cases with a latest result / test cases TCMS lists. */
  resultRate: Measured<number>;
  /** passed / (passed + failed), over each case's latest result. */
  passRate: Measured<number>;
  runs: RunWindow | null;
  evidence: QualityEvidence;
};

const RESTRICTED = "TCMS test run figures are not tied to your requirements, so they are shown to viewers with unrestricted visibility only.";

export function tcmsProgress(snap: Pick<TcmsEvidenceSnapshot, "progress" | "runs" | "partial">, reportsVisible: boolean): TcmsProgress {
  const blank = (state: TcmsProgress["state"], reason: string): TcmsProgress => ({ state, reason, cases: null, labelledDeprecated: null, withResult: null, executed: null, latest: null, notRun: null, resultRate: unknown(reason), passRate: unknown(reason), runs: null, evidence: "unavailable" });
  if (!reportsVisible) return blank("restricted", RESTRICTED);
  if (snap.runs === null) return blank("unknown", "No test run result could be read from TCMS, so no execution result is known.");
  const p = snap.progress;
  const withResult = RESULT_STATUSES.reduce((s, k) => s + p.latest[k], 0) + p.latest.other;
  const executed = p.latest.passed + p.latest.failed;
  return {
    state: "ok", reason: null, cases: p.cases, labelledDeprecated: p.labelledDeprecated, withResult, executed, latest: p.latest, notRun: p.cases - withResult,
    resultRate: ratio(withResult, p.cases, "Test cases with a result"), passRate: ratio(p.latest.passed, executed, "TCMS pass rate"),
    runs: snap.runs, evidence: snap.partial.length > 0 ? "incomplete" : "observed",
  };
}

// ---------- definitions (shown in "How these numbers are made") ----------

export const TCMS_DEFINITIONS: Record<string, Definition> = {
  tcms_design: {
    label: "TCMS requirement design coverage",
    formula: "Eligible requirements with at least one TCMS test case naming them / eligible requirements in projects TCMS has test cases for.",
    numerator: "Eligible requirements (the same set as above, limited to what you can see) that at least one TCMS test case names in its Jira key field.",
    denominator: "Eligible requirements in the Jira projects that at least one TCMS test case names. Requirements in other projects are listed as out of reach and are not counted as untested.",
    eligibility: "The Jira key on the TCMS test case is typed by a person. A key, a browse link or a list is read; anything else links to nothing. Only the exact issue is matched: a test case on an Epic does not cover the Epic's stories.",
    exclusions: "Requirements in projects TCMS does not reference. A test case on a moved or deleted issue. A deprecated label is NOT an exclusion: TCMS has no deprecated status and labelled cases are run, so they count and are flagged.",
    evidence: "Observed from TCMS; Incomplete when part of TCMS could not be read.",
    limitation: "It says a test case names the requirement, not that the case is any good or that it ran. It is separate from the Jira-based design coverage above and the two are not added together.",
  },
  tcms_execution: {
    label: "TCMS requirement execution coverage",
    formula: "Eligible requirements with at least one linked test case whose latest result is passed or failed / eligible requirements in TCMS-referenced projects.",
    numerator: "Requirements where at least one active linked test case has a latest result of passed or failed.",
    denominator: "As TCMS requirement design coverage.",
    eligibility: "A case's latest result is the status it has in the most recent test run that gives it one. A run where the case is still untested or in progress is not a result and never hides an earlier one. The same case in several runs counts once. Pending, aborted and deleted runs are ignored; paused and in-progress runs count for what they have recorded so far. A run is dated by its completion, or its last update while unfinished.",
    exclusions: "Blocked, skipped, retest and unknown results are not executed (as in the report-based figures).",
    evidence: "Observed from TCMS; Incomplete when a run could not be read.",
    limitation: "Executed to a result is not proof the requirement works: it says how the linked tests last ended. The five outcome buckets partition the denominator; a requirement with several linked cases is Passed only when every one of them passed.",
  },
  tcms_progress: {
    label: "TCMS execution progress",
    formula: "Test cases with a latest result / test cases TCMS lists; passed / (passed + failed) over those latest results.",
    numerator: "Test cases that have a result in any TCMS run; for the pass rate, those whose latest result is passed.",
    denominator: "Test cases TCMS lists; for the pass rate, cases whose latest result is passed or failed.",
    eligibility: "Not tied to Jira requirements, so it is not requirement coverage: it describes how much of TCMS's own suite has been run. Unrestricted viewers only.",
    exclusions: "Runs that are pending, aborted or deleted. Results for cases TCMS no longer lists. Cases with a deprecated label are included and counted separately.",
    evidence: "Observed from TCMS; Incomplete when a run could not be read.",
    limitation: "TCMS keeps no run history before its first recorded run, so the rate describes the window shown. A suite where most cases were never planned into a run reads low by design.",
  },
};

export const TCMS_DEFINITION_KEYS = ["tcms_design", "tcms_execution", "tcms_progress"] as const;

// ---------- the section the page shows ----------

export type Freshness = { fetchedAt: string; ageSeconds: number; source: "live" | "cache" | "last_good"; stale: boolean; cacheStore: "redis" | "memory"; failure: TcmsApiFailure | null };
export type LoadResult = { ok: true; snapshot: TcmsEvidenceSnapshot; freshness: Freshness } | { ok: false; reason: TcmsApiFailure | "warming" };

/** Why TCMS data is missing, in words for a person. Never carries a URL, status line or any detail of the connection. */
export function failureMessage(code: TcmsApiFailure | "warming"): string {
  switch (code) {
    case "disabled": return "The TCMS connection is not set up. An administrator can add it in Settings, Test Case Management Integration.";
    case "misconfigured": return "The TCMS connection settings are not valid. An administrator can correct them in Settings, Test Case Management Integration.";
    case "unauthorized": return "TCMS rejected the saved token. An administrator needs to replace it in Settings, Test Case Management Integration.";
    case "forbidden": return "The saved TCMS token is not allowed to read this data.";
    case "not_found": return "This TCMS build does not have the data Quality Coverage needs.";
    case "rate_limited": return "TCMS is asking for fewer requests. Try again in a minute.";
    case "timeout": return "TCMS did not answer in time.";
    case "unavailable": return "TCMS cannot be reached right now.";
    case "warming": return "TCMS data is being fetched for the first time. This can take a few seconds; reload to see it.";
    default: return "TCMS data could not be read.";
  }
}

export type TcmsAvailability = {
  state: "ok" | "stale" | "unavailable" | "warming";
  reason: string | null;
  code: TcmsApiFailure | "warming" | null;
  freshness: Freshness | null;
  /** Reasons the data is incomplete (a run that could not be read, links that could not be parsed). */
  partial: string[];
  canRefresh: boolean;
};
export type TcmsSection = {
  availability: TcmsAvailability;
  /** null when there is no TCMS data to match. */
  requirements: TcmsRequirementSummary | null;
  progress: TcmsProgress | null;
};

/** Everything the page needs, from one TCMS result and the eligible requirements the viewer can see. Unavailable TCMS is a stated state, never a zero. */
/** TCMS only knows now. For a past as-of date the Jira-side figures are as of then, so showing today's TCMS next to them would mix two moments. */
export const TCMS_PAST_AS_OF = "TCMS figures are current only, so they are not shown for a past as-of date. Remove the as-of date to see them.";

export function buildTcmsSection(input: { rows: Parameters<typeof analyseTcmsRequirements>[0]; load: LoadResult | null; reportsVisible: boolean; canRefresh: boolean; requirementsReason: string | null; /** A reason TCMS is deliberately not shown (it was not read). */ notShown?: string }): TcmsSection {
  const { load } = input;
  if (input.notShown || load === null) return { availability: { state: "unavailable", reason: input.notShown ?? failureMessage("unavailable"), code: null, freshness: null, partial: [], canRefresh: false }, requirements: null, progress: null };
  if (!load.ok) {
    return { availability: { state: load.reason === "warming" ? "warming" : "unavailable", reason: failureMessage(load.reason), code: load.reason, freshness: null, partial: [], canRefresh: input.canRefresh }, requirements: null, progress: null };
  }
  const reqs = input.requirementsReason ? null : analyseTcmsRequirements(input.rows, load.snapshot).summary;
  // The reasons a snapshot is incomplete carry TCMS-wide counts (how many runs, how many cases). A viewer who may not see TCMS-wide figures is told THAT
  // the figures may be incomplete, never how big TCMS is.
  const partial = load.snapshot.partial.length === 0 || input.reportsVisible ? load.snapshot.partial : [RESTRICTED_PARTIAL];
  const unknownReqs = (reason: string): TcmsRequirementSummary => ({ state: "unknown", reason, tcmsProjects: [], inReach: 0, outOfReach: 0, withCase: null, design: unknown(reason), executed: null, execution: unknown(reason), outcomes: null, withDeprecatedLabel: 0, executionKnown: true, evidence: "unavailable" });
  return {
    availability: { state: load.freshness.stale ? "stale" : "ok", reason: load.freshness.stale && load.freshness.failure ? `${failureMessage(load.freshness.failure)} The last copy is shown.` : null, code: load.freshness.failure, freshness: load.freshness, partial, canRefresh: input.canRefresh },
    requirements: reqs ?? unknownReqs(input.requirementsReason as string),
    progress: tcmsProgress(load.snapshot, input.reportsVisible),
  };
}

const RESTRICTED_PARTIAL = "Some TCMS data could not be read, so these figures may be incomplete.";
