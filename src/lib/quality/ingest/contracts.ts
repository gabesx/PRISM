// Integration-ready contract for PER-TEST RESULTS (Phase 6A-2).
//
// WHAT IS LIVE, WHAT IS NOT (do not claim more than this):
//   NOTHING supplies per-test pass/fail/blocked/skipped results today. test_results coverage is therefore ALWAYS `unavailable`. A Done Jira Test
//   Execution means the execution ACTIVITY completed, not that its tests passed. A Test Completion Report holds typed-in totals, not results.
//   The only registered adapter is the stub below; it performs no request, stores nothing and answers Unavailable.
//
// WHAT A FUTURE ADAPTER MUST SUPPLY (for one release or one run):
//   * a stable external id per result (the same test in the same run must keep the same id on every fetch, so a replay upserts instead of duplicating)
//   * the status, one of passed | failed | blocked | skipped (a test with no recorded outcome is NOT returned as skipped or passed)
//   * the SOURCE timestamp of the outcome (never the ingestion time) and the id of the run/execution it belongs to
//   * the Jira key of the test case when the tool knows it, and the release (version id) or run it is for
//   * an explicit `complete` flag when a page or the whole set was truncated; truncation makes coverage partial, never complete
//   Results must be written as observed facts (evidence `observed`) into quality_execution_snapshots (scope_kind external_run), append-only.

export type TestResultStatus = "passed" | "failed" | "blocked" | "skipped";

export type TestResult = {
  /** Stable id of this result in the source tool. */
  externalId: string;
  /** Id of the run/execution in the source tool. */
  runExternalId: string;
  testKey: string | null;
  status: TestResultStatus;
  /** When the outcome was recorded in the source (not when we read it). */
  executedAt: Date;
};

export type TestResultsQuery = { releaseVersionId?: number; runExternalId?: string; from?: Date; to?: Date; cursor?: string | null };
export type TestResultsPage = { available: true; results: TestResult[]; nextCursor: string | null; /** false when the source truncated this page's scope */ complete: boolean };
export type TestResultsUnavailable = { available: false; adapter: string; reason: string };
export const isTestResultsUnavailable = (x: unknown): x is TestResultsUnavailable => !!x && typeof x === "object" && (x as { available?: unknown }).available === false;

export interface TestResultsAdapter {
  readonly id: string;
  /** true only when the adapter really reads a test tool. The stub is false. */
  readonly live: boolean;
  readonly summary: string;
  fetchResults(query: TestResultsQuery): Promise<TestResultsPage | TestResultsUnavailable>;
}

export const NO_TEST_RESULTS_REASON = "No source supplies per-test pass/fail results";

export const stubTestResultsAdapter: TestResultsAdapter = {
  id: "none",
  live: false,
  summary: "Contract only. No test management tool is connected, so no per-test results exist in this application.",
  async fetchResults() {
    return { available: false, adapter: "none", reason: NO_TEST_RESULTS_REASON };
  },
};

const registry = new Map<string, TestResultsAdapter>([[stubTestResultsAdapter.id, stubTestResultsAdapter]]);
let active: TestResultsAdapter = stubTestResultsAdapter;

/** Register an adapter and make it the active one. Registering never changes coverage: only a run that actually stores results may do that. */
export function registerTestResultsAdapter(a: TestResultsAdapter): void {
  registry.set(a.id, a);
  active = a;
}
export const resolveTestResultsAdapter = (): TestResultsAdapter => active;
export const listTestResultsAdapters = (): TestResultsAdapter[] => [...registry.values()];
/** Test hook: back to the stub. */
export function resetTestResultsAdapters(): void {
  registry.clear();
  registry.set(stubTestResultsAdapter.id, stubTestResultsAdapter);
  active = stubTestResultsAdapter;
}
