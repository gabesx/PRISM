// Data Health: pure rules. Nothing here reads the database or the clock on its own, so every state a page shows can be
// reproduced from the inputs. The loader (dataHealthLoad.ts) gathers those inputs from records the app already keeps.

export const SOURCES = ["jira", "github", "confluence"] as const;
export type SourceKey = (typeof SOURCES)[number];
export const SOURCE_LABELS: Record<SourceKey, string> = { jira: "Jira", github: "GitHub", confluence: "Confluence" };

export type HealthState = "healthy" | "stale" | "failed" | "unknown" | "not_tracked";
export const STATE_LABELS: Record<HealthState, string> = {
  healthy: "Healthy",
  stale: "Stale",
  failed: "Failed",
  unknown: "Unknown",
  not_tracked: "Not tracked",
};

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/**
 * How long past the expected interval a source may be before it counts as stale. Not a measured value: the app has no
 * configured freshness threshold, so this is a derived allowance for the hourly trigger, the run's own duration and
 * scheduling jitter — at least 3 hours, or 15% of the interval, whichever is larger. A daily source is stale after about 27.6
 * hours; a weekly one after about 8.2 days.
 */
export function graceMs(intervalMs: number): number {
  return Math.max(3 * HOUR_MS, Math.round(intervalMs * 0.15));
}

/**
 * `slackMs` is extra time the schedule itself can add. The Jira "every N days" and monthly gates compare the whole elapsed time
 * with N days, so a run that finished a few minutes after the previous day's tick slips to the next day: up to one more day.
 */
export const staleAfterMs = (intervalMs: number, slackMs = 0): number => intervalMs + slackMs + graceMs(intervalMs);

// ---------- expected interval, from each source's own schedule ----------

export type JiraSchedule = {
  enabled: boolean;
  frequency: string | null;
  /** 1 = Monday .. 7 = Sunday; used when frequency is "weekly". */
  weekdays: number[];
  customDays: number;
};

export type Interval = { ms: number; label: string; slackMs?: number } | { ms: null; reason: string };

/** The longest gap between two consecutive scheduled weekdays (syncs Tuesday to Saturday leave a gap of 3 days from Saturday to Tuesday). */
export function longestWeekdayGapDays(weekdays: number[]): number | null {
  const days = [...new Set(weekdays.filter((d) => Number.isInteger(d) && d >= 1 && d <= 7))].sort((a, b) => a - b);
  if (days.length === 0) return null;
  if (days.length === 1) return 7;
  let longest = 0;
  for (let i = 0; i < days.length; i++) {
    const next = i === days.length - 1 ? days[0] + 7 : days[i + 1];
    longest = Math.max(longest, next - days[i]);
  }
  return longest;
}

const everyDays = (n: number, label: string, slackMs = 0): Interval => ({ ms: n * DAY_MS, label, ...(slackMs ? { slackMs } : {}) });

export function jiraExpectedInterval(s: JiraSchedule): Interval {
  if (!s.enabled) return { ms: null, reason: "Automatic Jira sync is turned off, so no sync is expected." };
  switch (s.frequency) {
    case "daily":
      return everyDays(1, "daily");
    case "weekly": {
      const gap = longestWeekdayGapDays(s.weekdays);
      return gap === null ? { ms: null, reason: "Weekly sync has no weekdays selected." } : everyDays(gap, gap === 7 ? "weekly" : `every ${gap} days at most (selected weekdays)`);
    }
    case "monthly":
      return everyDays(30, "monthly", DAY_MS);
    case "custom": {
      const n = Math.max(1, Math.floor(s.customDays) || 1);
      return everyDays(n, n === 1 ? "daily" : `every ${n} days`, n === 1 ? 0 : DAY_MS);
    }
    default:
      return { ms: null, reason: "The Jira sync frequency is not set to a known value." };
  }
}

export function githubExpectedInterval(frequency: string | null): Interval {
  if (frequency === "weekly") return everyDays(7, "weekly");
  if (frequency === "monthly") return everyDays(30, "monthly");
  if (frequency === "off" || frequency === null) return { ms: null, reason: "Automatic GitHub sync is turned off, so no sync is expected." };
  return { ms: null, reason: "The GitHub sync frequency is not set to a known value." };
}

/** Confluence has one fixed cadence in the scheduler: it syncs again once about 20 hours have passed since the last success. */
export const CONFLUENCE_INTERVAL_MS = 20 * HOUR_MS;
export const confluenceExpectedInterval = (): Interval => ({ ms: CONFLUENCE_INTERVAL_MS, label: "about every 20 hours (fixed)" });

// ---------- state ----------

export type AttemptStatus = "running" | "success" | "warning" | "failed";
export type Attempt = { status: AttemptStatus; startedAt: Date; finishedAt: Date | null; error: string | null };

export type SourceInput = {
  /** Credentials present and the integration switched on. */
  configured: boolean;
  /** Why it is not configured, when it is not. */
  notConfiguredReason?: string;
  interval: Interval;
  /** The most recent successful (or completed-with-warnings) sync. */
  lastSuccessAt: Date | null;
  /** The most recent attempt of any status; null when the source keeps no run history. */
  lastAttempt: Attempt | null;
  /** True when the app records every attempt (Jira, GitHub); false when it only records the last success (Confluence). */
  tracksAttempts: boolean;
};

export type SourceEvaluation = {
  state: HealthState;
  /** One plain sentence saying why. */
  reason: string;
  /** Milliseconds since the last success, or null when there has been none. */
  ageMs: number | null;
  staleAfterMs: number | null;
};

export function evaluateSource(input: SourceInput, now: Date): SourceEvaluation {
  const ageMs = input.lastSuccessAt ? Math.max(0, now.getTime() - input.lastSuccessAt.getTime()) : null;
  const threshold = input.interval.ms === null ? null : staleAfterMs(input.interval.ms, input.interval.slackMs);

  if (!input.configured) {
    return { state: "unknown", reason: input.notConfiguredReason ?? "The integration is not configured.", ageMs, staleAfterMs: threshold };
  }

  // A recorded failed attempt that no later success has replaced is a failure, however recent the last good sync was.
  const attempt = input.lastAttempt;
  if (attempt && attempt.status === "failed") {
    const failedAfterSuccess = !input.lastSuccessAt || attempt.startedAt.getTime() >= input.lastSuccessAt.getTime();
    if (failedAfterSuccess) {
      return { state: "failed", reason: "The latest synchronization attempt failed.", ageMs, staleAfterMs: threshold };
    }
  }

  if (input.interval.ms === null) {
    return {
      state: "unknown",
      reason: input.interval.reason,
      ageMs,
      staleAfterMs: null,
    };
  }
  if (!input.lastSuccessAt) {
    return { state: "unknown", reason: "No successful synchronization has been recorded yet.", ageMs: null, staleAfterMs: threshold };
  }
  if (ageMs! > threshold!) {
    return { state: "stale", reason: "The last successful synchronization is older than the expected interval allows.", ageMs, staleAfterMs: threshold };
  }
  return { state: "healthy", reason: "The last successful synchronization is within the expected interval.", ageMs, staleAfterMs: threshold };
}

/** The worst state among the sources that are configured and expected to run. Unknown when none is. */
export function overallState(states: { state: HealthState; configured: boolean; scheduled: boolean }[]): HealthState {
  const live = states.filter((s) => s.configured && s.scheduled);
  if (live.length === 0) return "unknown";
  for (const level of ["failed", "stale", "unknown"] as const) if (live.some((s) => s.state === level)) return level;
  return "healthy";
}

export function stateCounts(states: HealthState[]): Record<HealthState, number> {
  const out: Record<HealthState, number> = { healthy: 0, stale: 0, failed: 0, unknown: 0, not_tracked: 0 };
  for (const s of states) out[s] += 1;
  return out;
}

// ---------- run history ----------

/** Failed attempts in a row, counted from the newest. `runs` must be newest first; a run still in progress is skipped. */
export function consecutiveFailures(runs: { status: AttemptStatus }[]): number {
  let n = 0;
  for (const run of runs) {
    if (run.status === "running") continue;
    if (run.status !== "failed") break;
    n += 1;
  }
  return n;
}

export type Gap = { from: Date; to: Date; hours: number };

/**
 * Stretches between two consecutive successful syncs that were longer than `thresholdMs`, plus the open stretch from the
 * last success to `now`. Only stretches that start after the first success are counted: before it, nothing had run yet.
 */
export function syncGaps(successTimes: Date[], thresholdMs: number, now: Date, since: Date | null = null): Gap[] {
  const times = [...successTimes].sort((a, b) => a.getTime() - b.getTime());
  const gaps: Gap[] = [];
  for (let i = 1; i < times.length; i++) {
    const span = times[i].getTime() - times[i - 1].getTime();
    if (span > thresholdMs && (!since || times[i].getTime() >= since.getTime())) {
      gaps.push({ from: times[i - 1], to: times[i], hours: Math.round(span / HOUR_MS) });
    }
  }
  void now;
  return gaps;
}

export function durationSeconds(run: { startedAt: Date; finishedAt: Date | null }): number | null {
  if (!run.finishedAt) return null;
  const ms = run.finishedAt.getTime() - run.startedAt.getTime();
  return ms >= 0 ? Math.round(ms / 1000) : null;
}

const asRecord = (raw: string | null | undefined): Record<string, unknown> | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Issues checked in a Jira run, from the run's own summary. Null when the run recorded no such figure. */
export function jiraRecordsProcessed(summary: string | null | undefined): number | null {
  return num(asRecord(summary)?.issuesSynced);
}

/** Events a GitHub run saved. Null when the run recorded no such figure. */
export function githubRecordsProcessed(summary: string | null | undefined): number | null {
  const s = asRecord(summary);
  if (!s) return null;
  const saved = num(s.events_persisted);
  if (saved !== null) return saved;
  const parts = [s.prs, s.commits, s.issues, s.comments].map(num);
  return parts.some((p) => p !== null) ? parts.reduce<number>((sum, p) => sum + (p ?? 0), 0) : null;
}

// Error text comes from Jira, GitHub and the database, and managers can read it here. It is meant to say what went wrong, not to
// carry credentials, so anything that looks like one, a personal address, a path or an address on the network is replaced.
const REDACTIONS: [RegExp, string][] = [
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]"],
  [/\b(api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|token|password|passwd|authorization)(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi, "$1$2[redacted]"],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|ATATT[A-Za-z0-9_=-]{20,}|xox[a-z]-[A-Za-z0-9-]{10,}|AKIA[A-Z0-9]{12,})\b/g, "[redacted]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted]"],
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1[redacted]@"],
  [/(https?:\/\/[^\s?#"']+)[?#][^\s"']*/gi, "$1?[redacted]"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]"],
  [/\/(?:Users|home|app|var|usr|opt|root|tmp|etc)\/[^\s:)'"]+/g, "[path]"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, "[address]"],
  [/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, "[redacted]"],
];

/** Error text made safe to show: secrets, personal addresses, paths and network addresses replaced; whitespace flattened. */
export function sanitizeError(error: string): string {
  let out = error;
  for (const [pattern, replacement] of REDACTIONS) out = out.replace(pattern, replacement);
  return out.replace(/\s+/g, " ").trim();
}

export const truncateError = (error: string | null | undefined, max = 240): string | null => {
  if (!error) return null;
  const flat = sanitizeError(error);
  if (!flat) return null;
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

// ---------- data quality ----------

export type Severity = "ok" | "info" | "warning" | "error";

/** Checks about people and work look at the last 90 days: older work is history, not something to fix now. */
export const RECENT_DAYS = 90;

export type QualityCheckDef = {
  id: string;
  source: SourceKey | "roster";
  title: string;
  description: string;
  /** The level shown when the count is above zero. */
  severity: Exclude<Severity, "ok">;
};

export const QUALITY_CHECKS: readonly QualityCheckDef[] = [
  { id: "issues_assignee_no_squad", source: "jira", title: "Recent issues whose assignee has no squad", description: `Assigned Jira issues updated in the last ${RECENT_DAYS} days whose active assignee has no squad, on the roster or on the Jira user, so they roll up into no squad view. Counted only for people your performance visibility lets you see (everyone, if it is unrestricted); people outside it are outside your watch. Unassigned issues and older history are not counted.`, severity: "warning" },
  { id: "users_not_on_roster", source: "roster", title: "Recently active Jira users not on the roster", description: `Active Jira users with an assigned issue updated in the last ${RECENT_DAYS} days who match no roster member by Jira account id or by name. People with no recent work are not counted; the app cannot tell who is deliberately kept off the roster.`, severity: "warning" },
  { id: "roster_without_jira_user", source: "roster", title: "Roster members with no active Jira user", description: "Roster members that match no active Jira user by Jira account id or by name, so no Jira work can be attributed to them.", severity: "info" },
  { id: "issues_missing_created_date", source: "jira", title: "Issues without a created date", description: "Jira issues with no created date; they fall outside every date range.", severity: "error" },
  { id: "issues_resolved_before_created", source: "jira", title: "Issues resolved before they were created", description: "Jira issues whose resolution date is earlier than their created date.", severity: "error" },
  { id: "issues_missing_project", source: "jira", title: "Issues without a project", description: "Jira issues that are not linked to any project.", severity: "error" },
  { id: "issues_project_mismatch", source: "jira", title: "Issues whose key prefix differs from their project", description: "The prefix of the issue key differs from the key of the project the issue is linked to, or that project was removed. Often harmless: Jira keeps the old prefix after a project key change.", severity: "info" },
  { id: "duplicate_jira_emails", source: "jira", title: "Jira users sharing an email", description: "Active Jira users with the same email address.", severity: "warning" },
  { id: "duplicate_roster_accounts", source: "roster", title: "Roster members sharing a Jira account", description: "Roster rows pointing at the same Jira account id.", severity: "warning" },
  { id: "duplicate_roster_github", source: "roster", title: "Roster members sharing a GitHub login", description: "Roster rows with the same GitHub login.", severity: "warning" },
  { id: "github_incomplete_references", source: "github", title: "GitHub activity with incomplete references", description: "GitHub activity rows missing the external id, the link, or both author email and handle. Usually commits whose author email is not linked to a GitHub account; they cannot be credited to anyone.", severity: "info" },
  { id: "confluence_missing_creator", source: "confluence", title: "Confluence pages without a creator", description: "Stored Confluence pages with no creator account, which cannot be credited to anyone.", severity: "warning" },
];

export const QUALITY_CHECK_IDS = QUALITY_CHECKS.map((c) => c.id);
export const isQualityCheckId = (id: string): boolean => QUALITY_CHECK_IDS.includes(id);

export function severityFor(def: QualityCheckDef, count: number): Severity {
  return count > 0 ? def.severity : "ok";
}
