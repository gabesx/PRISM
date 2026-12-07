// Browser-safe issue helpers (types, classification, parsing).
//
// Split out of issues.ts so client components can import them without pulling in Prisma, the cache store
// and the other server-only modules that issues.ts needs for its loaders. Keep this file free of database,
// Redis and Node-only imports: src/lib/clientBoundary.test.ts fails if a client component can reach one.
// issues.ts re-exports everything here, so existing `@/lib/performance/issues` imports keep working.
import type { PerfConfig } from "./config";
import { todayStr } from "./dates";

// Normalized issue record — DB (star schema) and history modes both map to
// this shape so classification (PRD §6) runs identically for either source.
export type NormIssue = {
  id: number | null;
  issueKey: string;
  summary: string | null;
  createdDate: string | null;
  updatedDate: string | null;
  resolutionDate: string | null;
  resolvedAt: string | null;
  typeName: string | null;
  priorityName: string | null;
  severityName: string | null;
  statusName: string;
  statusCategory: string | null;
  statusReferenceId: string | null;
  projectKey: string | null;
  serviceName: string | null;
  parentKey: string | null;
  parentSummary: string | null;
  parentType: string | null;
  labels: string[];
  assigneeId: number | null;
  testerId: number | null;
  assigneeName: string | null;
  engineerName: string | null;
  testerName: string | null;
  ownerName: string | null;
  reporterName: string | null;
  storyPoint: number | null;
  estimatedStoryPoint: number | null;
  sprintCount: number;
  sprintName: string | null;
  inProgressSeconds: number | null;
  actualStart: string | null;
  actualEnd: string | null;
  dueDate: string | null;
  excluded: boolean;
  fromHistory: boolean;
};

const contains = (haystack: string, pattern: string) =>
  haystack.toLowerCase().includes(pattern.replace(/%/g, "").toLowerCase());

/** Comma-separated labels (as stored in history / star schema) → trimmed list. */
export function splitLabels(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

// PRD §6.1
export function effectiveSP(issue: Pick<NormIssue, "storyPoint" | "estimatedStoryPoint">): number {
  return Math.max(issue.storyPoint ?? 0, issue.estimatedStoryPoint ?? 0);
}

// PRD §6.4
export function isExcludedStatus(statusName: string, cfg: PerfConfig): boolean {
  return cfg.excludedStatusPatterns.some((p) => contains(statusName, p));
}

// PRD §6.5 — done / in-progress / backlog
export function classifyStatus(issue: NormIssue, cfg: PerfConfig): "done" | "in_progress" | "backlog" {
  const name = issue.statusName;
  const cat = issue.statusCategory?.toLowerCase() ?? null;
  const refDone =
    issue.statusReferenceId != null && cfg.doneStatusReferenceIds.includes(issue.statusReferenceId);
  const isDone = cat
    ? cfg.doneStatusCategoryKeys.includes(cat) ||
      cfg.doneStatusCategoryNames.some((n) => n.toLowerCase() === cat) ||
      refDone ||
      cfg.doneStatusNamePatterns.some((p) => contains(name, p))
    : // DB mode: dimension reference IDs first, name patterns as fallback
      refDone || cfg.doneStatusNamePatterns.some((p) => contains(name, p));
  if (isDone) return "done";
  const isInProgress = cat
    ? cfg.inProgressStatusCategoryKeys.includes(cat) ||
      cfg.inProgressStatusCategoryNames.some((n) => n.toLowerCase() === cat) ||
      cfg.inProgressStatusNamePatterns.some((p) => contains(name, p))
    : cfg.inProgressStatusNamePatterns.some((p) => contains(name, p));
  return isInProgress ? "in_progress" : "backlog";
}

// PRD §6.10
export function classifyEstimation(sp: number | null, est: number | null): string {
  if (sp == null || est == null || est <= 0 || sp <= 0) return "UNKNOWN";
  if (sp > est) return "UNDER_ESTIMATE";
  if (sp < est) return "OVER_ESTIMATE";
  return "ON_TIME";
}

// PRD §6.3 — division from the squad roster; stored Jira role as fallback
// when the division is unmapped ("" or "Other").
export function isQaUser(
  division: string | null,
  fallbackRole: string | null,
  cfg: PerfConfig
): boolean {
  const d = (division ?? "").trim();
  if (d && d.toLowerCase() !== "other") {
    if (cfg.qaDivisionNames.some((n) => n.toLowerCase() === d.toLowerCase())) return true;
    return cfg.testEngineerRoles.some((r) => r.toLowerCase() === d.toLowerCase());
  }
  const fb = (fallbackRole ?? "").trim();
  return fb !== "" && cfg.testEngineerRoles.some((r) => r.toLowerCase() === fb.toLowerCase());
}

// PRD §6.2 — narrowed to the two fields it needs so trend events (a lighter
// shape than the full NormIssue) can reuse it too.
export function issueMatchesUser(
  issue: Pick<NormIssue, "assigneeId" | "testerId">,
  userId: number,
  isQa: boolean
): boolean {
  if (issue.assigneeId === userId) return true;
  return isQa && issue.testerId === userId;
}

/**
 * PRD §6.12 — throughput scope is *creation*, not activity:
 *
 *   if created_date available:  created_date >= start AND (end == null OR created_date <= end)
 *   else:                       updated_date OR resolution_date in [start, end ?? today]
 *
 * updated/resolution are a fallback for issues with no creation date, not an
 * alternative way in. Scoping on activity instead (created OR updated OR
 * resolved) pulled in every issue merely *touched* during the period, which
 * inflated throughput, velocity, and every score derived from them.
 *
 * The fetch paths above stay wider than this on purpose — the history SQL and
 * the live JQL both prefilter on the OR of all three dates, so they remain a
 * superset and this filter is the single authoritative one.
 */
export function inDateScope(issue: NormIssue, start: string, end: string | null): boolean {
  if (issue.createdDate != null) {
    return issue.createdDate >= start && (end === null || issue.createdDate <= end);
  }
  const e = end ?? todayStr();
  const inRange = (d: string | null) => d != null && d >= start && d <= e;
  return inRange(issue.updatedDate) || inRange(issue.resolutionDate);
}

type Person = { accountId: string | null; name: string | null };

export function parsePerson(raw: string | null): Person | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      const obj = Array.isArray(parsed) ? parsed[0] : parsed;
      if (obj && typeof obj === "object") {
        return {
          accountId: obj.accountId ?? obj.account_id ?? null,
          name: obj.displayName ?? obj.display_name ?? obj.name ?? null,
        };
      }
    } catch {
      // plain name
    }
  }
  return { accountId: null, name: trimmed };
}

export type JiraUserLite = {
  id: number;
  jiraAccountId: string | null;
  name: string;
  role: string | null;
  level: string | null;
  tribe: string | null;
  squad: string | null;
};

/**
 * PRD §6.11 priority 1 — sum in-progress seconds from a chart_time_in_status
 * payload. Supports three shapes: array of `{status, seconds}` objects, a
 * status-keyed object, and Jira's encoded string
 * `{statusId}_*:*_{count}_*:*_{millis}_*|*_...` (status IDs resolved to names
 * via `statusNameByRefId`, populated by the status sync). Done and excluded
 * statuses never count, nor do `exclude_time_in_status_reference_ids`.
 */
export function parseChartTimeInStatus(
  raw: string | null,
  cfg: PerfConfig,
  statusNameByRefId?: Map<string, string>
): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const countsAsInProgress = (statusName: string): boolean =>
    !isExcludedStatus(statusName, cfg) &&
    !cfg.doneStatusNamePatterns.some((p) => contains(statusName, p)) &&
    cfg.inProgressStatusNamePatterns.some((p) => contains(statusName, p));

  let total = 0;
  try {
    const parsed = JSON.parse(trimmed);
    const add = (status: string, seconds: unknown) => {
      if (typeof seconds !== "number" || seconds <= 0) return;
      if (countsAsInProgress(status)) total += seconds;
    };
    if (Array.isArray(parsed)) {
      for (const e of parsed) if (e && typeof e === "object") add(String(e.status ?? ""), e.seconds);
    } else if (parsed && typeof parsed === "object") {
      for (const [status, seconds] of Object.entries(parsed)) add(status, seconds);
    } else {
      return null; // JSON scalar — not a recognized shape
    }
    return total > 0 ? Math.round(total) : null;
  } catch {
    // not JSON — try the encoded-string format
  }

  if (!trimmed.includes("_*:*_")) return null;
  for (const entry of trimmed.split("_*|*_")) {
    const parts = entry.split("_*:*_");
    if (parts.length < 3) continue;
    const statusId = parts[0].trim();
    const millis = Number(parts[2]);
    if (!statusId || !Number.isFinite(millis) || millis <= 0) continue;
    if (cfg.excludeTimeInStatusReferenceIds.includes(statusId)) continue;
    const statusName = statusNameByRefId?.get(statusId);
    // unresolvable status ids can't be classified — skip rather than guess
    if (statusName && countsAsInProgress(statusName)) total += millis / 1000;
  }
  return total > 0 ? Math.round(total) : null;
}
