/**
 * What the te-tcms API returns for the endpoints Performance is allowed to read (see client.ts for the list and why it is short).
 * Shapes are taken from te-tcms's route handlers (origin/main 9a6767e); `features` and `testPlans` were also confirmed against the live
 * service. Everything else is typed from the handler and not yet exercised live. Most list endpoints return the whole set (test cases run to thousands
 * of rows). EXCEPTION: GET /api/test-runs is server-paginated (default 25 per page, max 100, `meta.total`); reading only the first page silently drops every older run.
 * Dates arrive as ISO strings. Nullable fields are nullable in the database.
 */

export type TcmsHealth = { status: "ok" };

export type TcmsFeatureTree = {
  tribes: { id: number; name: string; slug: string }[];
  squads: { id: number; name: string; slug: string; tribeId: number }[];
  features: { id: number; squadId: number; parentId: number | null; name: string; key: string; color: string | null }[];
};

export type TcmsTestPlanStatus = "draft" | "active" | "completed" | "archived";

export type TcmsTestPlan = {
  id: number;
  title: string;
  description: string | null;
  status: TcmsTestPlanStatus;
  jiraKey: string | null;
  startDate: string | null;
  endDate: string | null;
  featureId: number | null;
  featureName: string | null;
  squadName: string | null;
  squadSlug: string | null;
  tribeSlug: string | null;
  createdAt: string | null;
};

export type TcmsTestRunStatus = "pending" | "in_progress" | "paused" | "completed" | "aborted";
/** `in_progress` is not in te-tcms's documented enum but is returned by the live service (a case being run); readers must tolerate statuses they do not know. */
export type TcmsRunCaseStatus = "untested" | "in_progress" | "passed" | "failed" | "blocked" | "skipped" | "retest";

export type TcmsTestRun = {
  id: number;
  title: string;
  status: TcmsTestRunStatus;
  isRegression: number;
  environment: string | null;
  buildVersion: string | null;
  jiraKey: string | null;
  testPlanId: number | null;
  planTitle: string | null;
  featureName: string | null;
  squadName: string | null;
  createdAt: string | null;
};

export type TcmsTestRunDetail = TcmsTestRun & {
  startedAt?: string | null;
  completedAt?: string | null;
  updatedAt?: string | null;
  deletedAt?: string | null;
  cases: { id: number; testRunId: number; testCaseId: number; status: TcmsRunCaseStatus; comment: string | null; title: string; jiraKey: string | null }[];
};

export type TcmsTestCase = {
  id: number;
  title: string;
  description: string | null;
  priority: "critical" | "high" | "medium" | "low";
  severity: string;
  isAutomated: number;
  isRegression: number;
  automationStatus: "not_automated" | "in_progress" | "automated" | null;
  jiraKey: string | null;
  labels: string | null;
  featureId: number;
  featureName: string;
  squadName: string;
  order: number | null;
};

/**
 * One squad's line of a regression release, as te-tcms builds it (lib/regression-report.ts, RegressionReportLine). Everything past `release` and `squad`
 * is optional or nullable here on purpose: the page reads it through `readRegressionRows`, which coerces each field, so a te-tcms build that adds,
 * drops or nulls a field degrades one cell instead of the page.
 */
export type TcmsRegressionLine = {
  runId?: number;
  release: string;
  squad: string;
  platformLabel?: string;
  dates?: string[];
  totalDays?: number;
  iosHours?: number | null;
  iosExecutor?: string | null;
  androidHours?: number | null;
  androidExecutor?: string | null;
  averageHours?: number | null;
  reduction?: number | null;
  baselineHours?: number;
  passed?: number;
  total?: number;
  passRate?: number;
  year?: string | null;
};

/** A release row: its own aggregate line plus one line per squad. */
export type TcmsRegressionRun = TcmsRegressionLine & { id?: number; lines?: TcmsRegressionLine[] };

/** Why a TCMS call returned no data. Lives here, not in client.ts, so a page can name it without importing the HTTP client. */
export type TcmsApiFailure =
  | "disabled" // not configured
  | "misconfigured" // configured but invalid
  | "unauthorized" // 401: the token is missing, unknown, expired or revoked
  | "forbidden" // 403: the token's owner lacks the role
  | "not_found" // 404: no such record, or this TCMS build does not have the route
  | "rate_limited" // 429 after the retries
  | "unavailable" // cannot connect, 5xx after the retries
  | "timeout"
  | "redirected" // any 3xx: never followed
  | "too_large"
  | "bad_response" // not JSON, or not the expected envelope
  | "error";
