// KPI alert engine: pure rules. Nothing here reads the database, the settings or the clock, so every result can be reproduced
// from its inputs. The loader (evaluate.ts) gathers the inputs from the canonical KPI code and the Data Health reports.

export type Severity = "warning" | "critical";
export type ScopeType = "organization" | "squad" | "source";
/**
 * breached: the condition holds. ok: it does not. insufficient_data: it could not be judged, and no alert is raised.
 */
export type EvalStatus = "breached" | "ok" | "insufficient_data";
/**
 * active: breached now. no_longer_breached: the previous comparison would have breached and this one does not. clear: not breached.
 * unknown: could not be judged. "no_longer_breached" is recomputed from today's data for both comparisons; it is not a record that an
 * alert was shown or acted on earlier, because the app keeps no alert history.
 */
export type Lifecycle = "active" | "no_longer_breached" | "clear" | "unknown";

export const RULE_IDS = [
  "team_completion_decline",
  "squad_completion_decline",
  "carry_over_increase",
  "workload_over_utilized_share",
  "source_freshness",
  "sync_failures",
  "unmapped_squad_issues",
  "unmatched_active_users",
] as const;
export type RuleId = (typeof RULE_IDS)[number];

export type RuleKind = "change" | "level";
export type RuleDef = {
  id: RuleId;
  kpi: string;
  /** The title when the rule is breached ("... fell"). */
  title: string;
  /** What the KPI is called when nothing is wrong, so a row that is fine does not read as a fall. */
  name: string;
  kind: RuleKind;
  /** For change rules: which direction is a deterioration. */
  direction?: "decrease" | "increase";
  /** The unit of the threshold. "pp" = percentage points, "ratio" = a multiple, "count" = a number of failures or records, "percent" = a share. */
  unit: "pp" | "ratio" | "count" | "percent";
  category: "performance" | "reliability";
  /** What the KPI is, in one sentence (shown on the alert). */
  definition: string;
  /** Only administrators see this rule: it reads a field that is admin-only elsewhere in the app. */
  adminOnly: boolean;
  /** Needs a number of observations to be meaningful. */
  usesSample: boolean;
  /** Proposed default, not approved: the rule starts switched off until an admin turns it on. */
  defaults: { enabled: boolean; threshold: number; severity: Severity; minSample: number };
};

export const RULES: Record<RuleId, RuleDef> = {
  team_completion_decline: {
    id: "team_completion_decline", name: "Team completion rate", kpi: "team_completion_rate", title: "Team completion rate fell", kind: "change", direction: "decrease", unit: "pp", category: "performance",
    definition: "Completed story points divided by assigned story points, for issues created in the period (the Team Performance 'Team completion').",
    adminOnly: false, usesSample: true, defaults: { enabled: true, threshold: 10, severity: "warning", minSample: 10 },
  },
  squad_completion_decline: {
    id: "squad_completion_decline", name: "Squad completion rate", kpi: "squad_completion_rate", title: "Squad completion rate fell", kind: "change", direction: "decrease", unit: "pp", category: "performance",
    definition: "Completed story points divided by assigned story points for a squad, for issues created in the period (the squad roll-up completion rate).",
    adminOnly: false, usesSample: true, defaults: { enabled: true, threshold: 10, severity: "warning", minSample: 10 },
  },
  carry_over_increase: {
    id: "carry_over_increase", name: "Carry-over rate", kpi: "carry_over_rate", title: "Carry-over rate rose", kind: "change", direction: "increase", unit: "pp", category: "performance",
    definition: "Share of issues that went through more than one sprint. A squad's rate is weighted by issues; the organisation figure is the mean of members' rates.",
    adminOnly: false, usesSample: true, defaults: { enabled: true, threshold: 10, severity: "warning", minSample: 10 },
  },
  workload_over_utilized_share: {
    id: "workload_over_utilized_share", name: "Members over capacity", kpi: "over_utilized_share", title: "Many members over-utilised", kind: "level", unit: "percent", category: "performance",
    definition: "Share of a squad's members whose assigned points exceed their expected capacity by the over-utilisation limit, in the latest period.",
    adminOnly: true, usesSample: true, defaults: { enabled: false, threshold: 40, severity: "warning", minSample: 5 },
  },
  source_freshness: {
    id: "source_freshness", name: "Source freshness", kpi: "source_freshness", title: "A data source is overdue", kind: "level", unit: "ratio", category: "reliability",
    definition: "Time since the last successful sync, as a multiple of the source's expected interval (from Data Health).",
    adminOnly: false, usesSample: false, defaults: { enabled: true, threshold: 2, severity: "warning", minSample: 0 },
  },
  sync_failures: {
    id: "sync_failures", name: "Sync failures", kpi: "consecutive_sync_failures", title: "Repeated sync failures", kind: "level", unit: "count", category: "reliability",
    definition: "Sync attempts that failed in a row, newest first (from the recorded run history).",
    adminOnly: false, usesSample: false, defaults: { enabled: true, threshold: 3, severity: "critical", minSample: 0 },
  },
  unmapped_squad_issues: {
    id: "unmapped_squad_issues", name: "Issues with no squad", kpi: "issues_assignee_no_squad", title: "Many recent issues have no squad", kind: "level", unit: "count", category: "reliability",
    definition: "Recent issues whose assignee has no squad (the Data Health check of the same name), counted for the people the viewer's performance visibility allows. Compared with a fixed limit, not with an earlier value.",
    adminOnly: false, usesSample: false, defaults: { enabled: false, threshold: 500, severity: "warning", minSample: 0 },
  },
  unmatched_active_users: {
    id: "unmatched_active_users", name: "Users not on the roster", kpi: "users_not_on_roster", title: "Many active users are not on the roster", kind: "level", unit: "count", category: "reliability",
    definition: "Recently active Jira users matching no roster member (the Data Health check of the same name). Compared with a fixed limit, not with an earlier value.",
    adminOnly: false, usesSample: false, defaults: { enabled: false, threshold: 25, severity: "warning", minSample: 0 },
  },
};

/** Rules the app cannot evaluate reliably today, with the reason. They are listed, never switched on. */
export const UNSUPPORTED_RULES: { id: string; title: string; reason: string }[] = [
  {
    id: "test_completion_decline",
    title: "Test completion rate fell",
    reason: "Test completion figures are typed into each report by hand for a single release, so there is no consistent value to compare between equivalent periods.",
  },
  {
    id: "individual_performance",
    title: "Individual performance alerts",
    reason: "Not provided: activity counts for one person do not reliably show performance, and the app does not hold enough comparable history. Always off.",
  },
];

export type RuleConfig = { enabled: boolean; threshold: number; severity: Severity; minSample: number };
export type AlertConfig = {
  /** Master switch. Off until an administrator turns it on; nothing is evaluated while it is off. */
  enabled: boolean;
  /** Length of each comparison period, in days. */
  windowDays: number;
  /**
   * How many days back the compared periods end. Completion and carry-over group issues by the day they were created and read
   * their status today, so recent periods are still maturing; comparing them with older ones would show a fall that is only age.
   */
  lagDays: number;
  rules: Record<RuleId, RuleConfig>;
};

export const DEFAULT_WINDOW_DAYS = 30;
export const DEFAULT_LAG_DAYS = 90;

export function defaultConfig(): AlertConfig {
  const rules = {} as Record<RuleId, RuleConfig>;
  for (const id of RULE_IDS) rules[id] = { ...RULES[id].defaults };
  return { enabled: false, windowDays: DEFAULT_WINDOW_DAYS, lagDays: DEFAULT_LAG_DAYS, rules };
}

export const LIMITS = {
  windowDays: { min: 7, max: 90 },
  lagDays: { min: 0, max: 365 },
  threshold: { pp: { min: 1, max: 100 }, ratio: { min: 1, max: 20 }, count: { min: 1, max: 100000 }, percent: { min: 1, max: 100 } },
  minSample: { min: 1, max: 1000 },
} as const;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * A configuration from a request: strict, null on anything unexpected (unknown rule, wrong type, out of range). Missing fields
 * take their defaults, so an older stored value still validates.
 */
export function parseConfig(value: unknown): { ok: true; config: AlertConfig } | { ok: false; message: string } {
  if (!isRecord(value)) return { ok: false, message: "The configuration must be an object." };
  const base = defaultConfig();
  const out: AlertConfig = { ...base, rules: { ...base.rules } };
  for (const key of Object.keys(value)) if (!["enabled", "windowDays", "lagDays", "rules"].includes(key)) return { ok: false, message: `Unknown setting "${key}".` };

  if (value.enabled !== undefined) {
    if (typeof value.enabled !== "boolean") return { ok: false, message: "enabled must be true or false." };
    out.enabled = value.enabled;
  }
  for (const key of ["windowDays", "lagDays"] as const) {
    if (value[key] === undefined) continue;
    const n = value[key];
    const lim = LIMITS[key];
    if (typeof n !== "number" || !Number.isInteger(n) || n < lim.min || n > lim.max) return { ok: false, message: `${key} must be a whole number from ${lim.min} to ${lim.max}.` };
    out[key] = n;
  }
  if (value.rules !== undefined) {
    if (!isRecord(value.rules)) return { ok: false, message: "rules must be an object." };
    for (const [id, raw] of Object.entries(value.rules)) {
      if (!(RULE_IDS as readonly string[]).includes(id)) return { ok: false, message: `Unknown rule "${id}".` };
      const def = RULES[id as RuleId];
      if (!isRecord(raw)) return { ok: false, message: `Rule ${id} must be an object.` };
      for (const key of Object.keys(raw)) if (!["enabled", "threshold", "severity", "minSample"].includes(key)) return { ok: false, message: `Unknown field "${key}" on rule ${id}.` };
      const rule = { ...out.rules[id as RuleId] };
      if (raw.enabled !== undefined) {
        if (typeof raw.enabled !== "boolean") return { ok: false, message: `${id}: enabled must be true or false.` };
        rule.enabled = raw.enabled;
      }
      if (raw.threshold !== undefined) {
        const lim = LIMITS.threshold[def.unit];
        if (typeof raw.threshold !== "number" || !Number.isFinite(raw.threshold) || raw.threshold < lim.min || raw.threshold > lim.max) return { ok: false, message: `${id}: threshold must be a number from ${lim.min} to ${lim.max}.` };
        if ((def.unit === "count") && !Number.isInteger(raw.threshold)) return { ok: false, message: `${id}: threshold must be a whole number.` };
        rule.threshold = raw.threshold;
      }
      if (raw.severity !== undefined) {
        if (raw.severity !== "warning" && raw.severity !== "critical") return { ok: false, message: `${id}: severity must be "warning" or "critical".` };
        rule.severity = raw.severity;
      }
      if (raw.minSample !== undefined) {
        const lowest = def.usesSample ? LIMITS.minSample.min : 0; // a rule that counts no observations has no sample to require
        if (typeof raw.minSample !== "number" || !Number.isInteger(raw.minSample) || raw.minSample < lowest || raw.minSample > LIMITS.minSample.max) return { ok: false, message: `${id}: minSample must be a whole number from ${lowest} to ${LIMITS.minSample.max}.` };
        rule.minSample = raw.minSample;
      }
      out.rules[id as RuleId] = rule;
    }
  }
  return { ok: true, config: out };
}

/** What is stored, as a full config. Anything that no longer validates reads as the defaults (so rules stay off). */
export function readConfig(stored: unknown): AlertConfig {
  if (stored === undefined || stored === null) return defaultConfig();
  const parsed = parseConfig(stored);
  return parsed.ok ? parsed.config : defaultConfig();
}

// ---------- periods ----------

export type Period = { start: string; end: string };
const DAY_MS = 86_400_000;
const dayNumber = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`) / DAY_MS;
const toYmd = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);

/**
 * The compared periods, newest first: `windows[0]` is the current one, `[1]` the one before it, `[2]` the one before that. They are
 * the same length and touch without overlapping. The newest ends `lagDays` before `today`.
 */
export function comparisonWindows(today: string, windowDays: number, lagDays: number): [Period, Period, Period] {
  const t = dayNumber(today);
  const mk = (i: number): Period => {
    const end = t - lagDays - i * windowDays;
    return { start: toYmd(end - windowDays + 1), end: toYmd(end) };
  };
  return [mk(0), mk(1), mk(2)];
}

// ---------- evaluation ----------

export type Scope = { type: ScopeType; id: string; label: string };
export type Observation = { value: number | null; sample: number; members?: number };

export type AlertEvaluation = {
  ruleId: RuleId;
  kpi: string;
  title: string;
  /** Neutral name of the KPI, for rows that are not breached. */
  kpiName: string;
  category: RuleDef["category"];
  scope: Scope;
  status: EvalStatus;
  lifecycle: Lifecycle;
  severity: Severity;
  currentPeriod: Period | null;
  previousPeriod: Period | null;
  currentValue: number | null;
  previousValue: number | null;
  /** Percentage points for rates; the plain difference otherwise. Null when there is no earlier value. */
  absoluteChange: number | null;
  /** (current - previous) / previous. Null when the earlier value is zero or missing. Never used to decide a breach. */
  relativeChange: number | null;
  threshold: number;
  thresholdUnit: RuleDef["unit"];
  /** The number of observations behind each side, so a reader can judge how much weight a figure carries. */
  sample: { current: number | null; previous: number | null };
  evaluatedAt: string;
  /** State of the data the figure rests on (Healthy / Stale / Failed / Unknown), from Data Health. */
  dataFreshness: "healthy" | "stale" | "failed" | "unknown";
  explanation: string;
  /** Why no judgement was made, when status is insufficient_data. */
  reason: string | null;
  /** One alert per rule, scope and compared period: the same key never appears twice. */
  dedupeKey: string;
  /** Values for the periods from oldest to newest, for the detail chart, where the rule has them. */
  history: { period: Period; value: number | null }[];
  adminOnly: boolean;
  link: string;
};

const EPS = 1e-9;
const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;
const round2 = (n: number) => Math.round(n * 100) / 100;

export const dedupeKeyOf = (ruleId: RuleId, scope: Scope, period: Period | null): string => `${ruleId}|${scope.type}:${scope.id}|${period ? `${period.start}..${period.end}` : "now"}`;

type Base = {
  def: RuleDef;
  cfg: RuleConfig;
  scope: Scope;
  now: Date;
  freshness: AlertEvaluation["dataFreshness"];
  link: string;
};

function shell(b: Base, status: EvalStatus, partial: Partial<AlertEvaluation>): AlertEvaluation {
  const evaluation: AlertEvaluation = {
    ruleId: b.def.id,
    kpi: b.def.kpi,
    title: b.def.title,
    kpiName: b.def.name,
    category: b.def.category,
    scope: b.scope,
    status,
    lifecycle: status === "breached" ? "active" : status === "ok" ? "clear" : "unknown",
    severity: b.cfg.severity,
    currentPeriod: null,
    previousPeriod: null,
    currentValue: null,
    previousValue: null,
    absoluteChange: null,
    relativeChange: null,
    threshold: b.cfg.threshold,
    thresholdUnit: b.def.unit,
    sample: { current: null, previous: null },
    evaluatedAt: b.now.toISOString(),
    dataFreshness: b.freshness,
    explanation: "",
    reason: null,
    dedupeKey: "",
    history: [],
    adminOnly: b.def.adminOnly,
    link: b.link,
    ...partial,
  };
  evaluation.dedupeKey = dedupeKeyOf(b.def.id, b.scope, evaluation.currentPeriod);
  return evaluation;
}

export function insufficient(b: Base, reason: string, partial: Partial<AlertEvaluation> = {}): AlertEvaluation {
  return shell(b, "insufficient_data", { ...partial, reason, explanation: `Not evaluated: ${reason}` });
}

export type ChangeInput = Base & {
  current: Observation & { period: Period };
  previous: Observation & { period: Period };
  history?: { period: Period; value: number | null }[];
};

/**
 * A rate that moved by at least `threshold` percentage points in the bad direction. Rates are fractions (0.62 = 62%), so the change
 * is in points, not a percentage of the old value. The boundary counts: a fall of exactly the threshold is a breach.
 */
export function evaluateChange(i: ChangeInput): AlertEvaluation {
  const { def, cfg } = i;
  const periods = { currentPeriod: i.current.period, previousPeriod: i.previous.period, sample: { current: i.current.sample, previous: i.previous.sample } };
  if (i.freshness !== "healthy") {
    return insufficient(i, `the data behind it is ${i.freshness === "unknown" ? "of unknown freshness" : i.freshness} (see Data Health)`, periods);
  }
  if (i.current.value === null || i.previous.value === null || !Number.isFinite(i.current.value) || !Number.isFinite(i.previous.value)) {
    return insufficient(i, "one of the two periods has no figure", periods);
  }
  if (cfg.minSample > 0 && (i.current.sample < cfg.minSample || i.previous.sample < cfg.minSample)) {
    return insufficient(i, `too few observations (${i.current.sample} now, ${i.previous.sample} before; at least ${cfg.minSample} each are needed)`, periods);
  }
  const change = round2((i.current.value - i.previous.value) * 100);
  const bad = def.direction === "decrease" ? -change : change;
  const breached = bad >= cfg.threshold - EPS;
  const relative = i.previous.value > 0 ? round2((i.current.value - i.previous.value) / i.previous.value) : null;
  const verb = def.direction === "decrease" ? "fell" : "rose";
  const explanation = breached
    ? `${def.title.replace(/ (fell|rose)$/, "")} ${verb} ${Math.abs(change)} percentage points, from ${pct(i.previous.value)} to ${pct(i.current.value)}, which reaches the ${cfg.threshold}-point threshold.`
    : `${def.title.replace(/ (fell|rose)$/, "")} moved ${change > 0 ? "+" : ""}${change} percentage points (${pct(i.previous.value)} to ${pct(i.current.value)}); the threshold is a ${def.direction === "decrease" ? "fall" : "rise"} of ${cfg.threshold} points.`;
  return shell(i, breached ? "breached" : "ok", {
    ...periods,
    currentValue: i.current.value,
    previousValue: i.previous.value,
    absoluteChange: change,
    relativeChange: relative,
    explanation,
    history: i.history ?? [],
  });
}

export type LevelInput = Base & {
  value: number | null;
  sample?: number | null;
  period?: Period | null;
  /** Wording for the breach, e.g. "3 sync attempts in a row failed". */
  describe: (value: number, threshold: number) => string;
  /** The value read as the rule's own unit, e.g. a multiple of the interval. */
  history?: { period: Period; value: number | null }[];
};

/** A figure that reaches a fixed limit. The boundary counts. */
export function evaluateLevel(i: LevelInput): AlertEvaluation {
  const { def, cfg } = i;
  const periods = { currentPeriod: i.period ?? null, sample: { current: i.sample ?? null, previous: null } };
  if (i.value === null || !Number.isFinite(i.value)) return insufficient(i, "there is no figure to judge", periods);
  if (def.usesSample && cfg.minSample > 0 && (i.sample ?? 0) < cfg.minSample) {
    return insufficient(i, `too few observations (${i.sample ?? 0}; at least ${cfg.minSample} are needed)`, { ...periods, currentValue: i.value });
  }
  const breached = i.value >= cfg.threshold - EPS;
  const text = i.describe(i.value, cfg.threshold);
  return shell(i, breached ? "breached" : "ok", {
    ...periods,
    currentValue: i.value,
    explanation: breached ? `${text}, which reaches the limit of ${cfg.threshold}.` : `${text}; the limit is ${cfg.threshold}.`,
    history: i.history ?? [],
  });
}

/**
 * Whether a condition is breached now, and whether the comparison one period earlier would have been. Without stored history this is
 * all the app can say: it is a recalculation from today's data, not evidence that an alert was ever raised, seen or resolved, and it
 * says nothing about acknowledgement or muting.
 */
export function withLifecycle(now: AlertEvaluation, earlier: AlertEvaluation | null): AlertEvaluation {
  if (now.status === "breached") return { ...now, lifecycle: "active" };
  if (now.status === "ok") return { ...now, lifecycle: earlier && earlier.status === "breached" ? "no_longer_breached" : "clear" };
  return { ...now, lifecycle: "unknown" };
}

/** Drops repeats of the same rule, scope and period, keeping the first. */
export function dedupe(evaluations: AlertEvaluation[]): AlertEvaluation[] {
  const seen = new Set<string>();
  const out: AlertEvaluation[] = [];
  for (const e of evaluations) {
    if (seen.has(e.dedupeKey)) continue;
    seen.add(e.dedupeKey);
    out.push(e);
  }
  return out;
}

export type AlertSummary = {
  active: number;
  critical: number;
  warning: number;
  noLongerBreached: number;
  notEvaluated: number;
  highest: Severity | null;
};

export function summarizeAlerts(evaluations: AlertEvaluation[]): AlertSummary {
  const active = evaluations.filter((e) => e.lifecycle === "active");
  const critical = active.filter((e) => e.severity === "critical").length;
  return {
    active: active.length,
    critical,
    warning: active.length - critical,
    noLongerBreached: evaluations.filter((e) => e.lifecycle === "no_longer_breached").length,
    notEvaluated: evaluations.filter((e) => e.status === "insufficient_data").length,
    highest: critical > 0 ? "critical" : active.length > 0 ? "warning" : null,
  };
}
