// Phase 4D: bottleneck and risk rules. Pure and deterministic: every rule is a function of explicit inputs and its configuration; no database, clock or
// network. A rule only runs when it is enabled AND the data it needs exists; otherwise its result is UNKNOWN (never a reassuring "ok").
//
// Conventions are the KPI Alerts ones: Severity "warning" | "critical", rules default OFF, per-rule threshold / severity / minimum sample, "insufficient
// data" is an explicit state. Rules say what was MEASURED against what LIMIT; they never claim a cause. "Age" is time since creation, not time in a status,
// and a long-open blocked issue is not evidence of any particular dependency.

import type { Severity } from "@/lib/performance/alerts/engine";
import type { Ymd } from "@/lib/capacity/calc";

export type { Severity };
export type RiskSeverity = "informational" | "warning" | "critical" | "unknown";

export const RISK_RULE_IDS = [
  "excessive_wip",
  "aging_blocked_work",
  "capacity_shortfall",
  "concentrated_ownership",
  "persistent_carry_over",
  "high_priority_backlog_growth",
  "repeated_scope_increase",
  "unassigned_critical_issues",
  "stale_source_data",
] as const;
export type RiskRuleId = (typeof RISK_RULE_IDS)[number];

export type RiskRuleDef = {
  id: RiskRuleId;
  title: string;
  /** What is measured. */
  formula: string;
  /** How to read a breach (and what it does NOT show). */
  interpretation: string;
  /** What data must exist for the rule to be evaluated at all. */
  requires: string;
  unit: "count" | "percent" | "ratio" | "hours" | "sprints";
  recommendation: string;
  limitation: string;
  /** Rules with an age parameter. */
  usesAgeDays?: boolean;
  defaults: RuleConfig;
};
export type RuleConfig = { enabled: boolean; threshold: number; severity: Severity; minSample: number; ageDays?: number };

export const RISK_RULES: Record<RiskRuleId, RiskRuleDef> = {
  excessive_wip: {
    id: "excessive_wip", title: "Excessive work in progress", unit: "ratio",
    formula: "In-progress issues divided by the number of people who hold in-progress issues, for the squad.",
    interpretation: "A high ratio means work is spread thinly across what is already started. It does not show that anyone is overloaded: issue counts are not effort.",
    requires: "At least the minimum number of in-progress issues in the squad.",
    recommendation: "Review whether started work is being finished before more is begun; check whether the status mapping marks the right issues in progress.",
    limitation: "Counts issues, not effort; epics and other WIP-excluded types are not counted.",
    defaults: { enabled: false, threshold: 3, severity: "warning", minSample: 5 },
  },
  aging_blocked_work: {
    id: "aging_blocked_work", title: "Aging blocked work", unit: "count", usesAgeDays: true,
    formula: "Active issues marked blocked (a Blocked status, or an unfinished 'blocks' link) that were created at least N days ago.",
    interpretation: "Issues that have been blocked and open for a long time. The age is since creation; it is not how long the issue has been blocked and it does not identify what blocks it.",
    requires: "A blocked signal in the data (a Blocked status or 'blocks' links). Without one the rule is Unknown.",
    recommendation: "Look at these issues and find out, with their owners, whether each is still blocked and who can unblock it.",
    limitation: "Jira's Flagged field is not captured; blocked is derived only from status names and link data.",
    defaults: { enabled: false, threshold: 1, severity: "warning", minSample: 1, ageDays: 14 },
  },
  capacity_shortfall: {
    id: "capacity_shortfall", title: "Capacity shortfall for the next sprint", unit: "ratio",
    formula: "The Forecast outlook for the squad's next sprint: breached when demand exceeds the typical observed delivery rate (warning) or every observed rate (critical).",
    interpretation: "Planned demand is larger than what comparable past sprints delivered with comparable capacity. It is a planning signal, not a prediction of failure.",
    requires: "A future or active sprint, a forecast with status ok (3+ comparable sprints, known capacity, known demand).",
    recommendation: "Consider whether scope, assignments or capacity inputs should be reviewed before the sprint starts.",
    limitation: "Inherits every limit of the forecast method (see Forecast). Severity is fixed by the outlook, not by the configured severity.",
    defaults: { enabled: false, threshold: 1, severity: "warning", minSample: 3 },
  },
  concentrated_ownership: {
    id: "concentrated_ownership", title: "Concentrated work ownership", unit: "percent",
    formula: "Largest single person's share of the squad's in-progress issues.",
    interpretation: "Much of the squad's started work sits with one person, which is a planning dependency. It says nothing about that person's performance.",
    requires: "At least the minimum number of in-progress issues in the squad.",
    recommendation: "Check whether the distribution is intended (for example specialist work) and whether coverage exists.",
    limitation: "Counts issues; a person may legitimately hold many small issues.",
    defaults: { enabled: false, threshold: 60, severity: "warning", minSample: 5 },
  },
  persistent_carry_over: {
    id: "persistent_carry_over", title: "Persistent sprint carry-over", unit: "sprints",
    formula: "Number of the most recent N closed sprints in which carried-over story points were at least the limit (%) of committed points.",
    interpretation: "The squad repeatedly leaves a large share of committed work unfinished. It does not say why.",
    requires: "At least N closed sprints with committed points and reliable sprint history.",
    recommendation: "Review commitment sizing against delivered work in recent retrospectives.",
    limitation: "Uses reconstructed sprint history; sprints with incomplete history are not used.",
    defaults: { enabled: false, threshold: 30, severity: "warning", minSample: 3 },
  },
  high_priority_backlog_growth: {
    id: "high_priority_backlog_growth", title: "High-priority backlog growing", unit: "count",
    formula: "Open issues of a high priority (Highest, Critical, Blocker, High) at the end of each of the last 4 weeks; breached when the count rose every week and is at least the limit.",
    interpretation: "High-priority work is accumulating faster than it is finished.",
    requires: "Creation and resolution dates for the squad's issues across the last 5 weeks.",
    recommendation: "Review intake and triage of high-priority issues.",
    limitation: "Built from creation and resolution dates only; an issue re-prioritised later is counted at its current priority.",
    defaults: { enabled: false, threshold: 5, severity: "warning", minSample: 4 },
  },
  repeated_scope_increase: {
    id: "repeated_scope_increase", title: "Repeated scope increases", unit: "sprints",
    formula: "Number of the most recent N closed sprints in which points added after the start were at least the limit (%) of committed points.",
    interpretation: "Work is routinely added after a sprint starts.",
    requires: "At least N closed sprints with committed points and reliable sprint history.",
    recommendation: "Review how mid-sprint requests are accepted.",
    limitation: "Added work may be planned replacement of removed work; only additions are counted.",
    defaults: { enabled: false, threshold: 20, severity: "warning", minSample: 3 },
  },
  unassigned_critical_issues: {
    id: "unassigned_critical_issues", title: "Unassigned critical issues", unit: "count",
    formula: "Active issues of the highest priorities (Highest, Critical, Blocker) with no assignee.",
    interpretation: "Urgent work that nobody owns.",
    requires: "Visibility of unassigned issues: only viewers who can see everyone can evaluate this rule, because unassigned issues cannot be attributed to a visible person.",
    recommendation: "Assign an owner or confirm the priority.",
    limitation: "Priority names are matched by name; a differently named scheme will not match.",
    defaults: { enabled: false, threshold: 1, severity: "critical", minSample: 1 },
  },
  stale_source_data: {
    id: "stale_source_data", title: "Stale or incomplete source data", unit: "hours",
    formula: "Hours since the Jira data in scope was last written by the sync.",
    interpretation: "Every other figure is only as current as this.",
    requires: "At least one issue in scope.",
    recommendation: "Check Settings → Data Health and the Jira sync.",
    limitation: "Measures the last write, not whether Jira itself changed.",
    defaults: { enabled: false, threshold: 48, severity: "warning", minSample: 1 },
  },
};

/** Rules the app cannot evaluate from the data it holds. Listed with the reason; never switched on. */
export const UNSUPPORTED_RISK_RULES: { id: string; title: string; reason: string }[] = [
  { id: "long_review_wait", title: "Long review waiting time", reason: "Pull request review timestamps (review requested, first review) are not captured: the SCM data holds an activity time and a free-form metadata blob, not review events." },
];

export type RiskConfig = { rules: Record<RiskRuleId, RuleConfig> };
export const defaultRiskConfig = (): RiskConfig => ({ rules: Object.fromEntries(RISK_RULE_IDS.map((id) => [id, { ...RISK_RULES[id].defaults }])) as Record<RiskRuleId, RuleConfig> });
export const RISK_LIMITS = { threshold: { min: 0, max: 100000 }, minSample: { min: 1, max: 1000 }, ageDays: { min: 1, max: 730 } } as const;

export function parseRiskConfig(raw: unknown): { ok: true; config: RiskConfig } | { ok: false; message: string } {
  const cfg = defaultRiskConfig();
  if (raw === undefined || raw === null) return { ok: true, config: cfg };
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, message: "Expected an object." };
  const rules = (raw as { rules?: unknown }).rules;
  if (rules === undefined) return { ok: true, config: cfg };
  if (typeof rules !== "object" || rules === null || Array.isArray(rules)) return { ok: false, message: "rules must be an object." };
  for (const [id, v] of Object.entries(rules)) {
    if (!(RISK_RULE_IDS as readonly string[]).includes(id)) return { ok: false, message: `Unknown rule ${id}.` };
    if (typeof v !== "object" || v === null) return { ok: false, message: `${id}: expected an object.` };
    const r = v as Record<string, unknown>;
    const cur = cfg.rules[id as RiskRuleId];
    if (r.enabled !== undefined) { if (typeof r.enabled !== "boolean") return { ok: false, message: `${id}: enabled must be true or false.` }; cur.enabled = r.enabled; }
    if (r.threshold !== undefined) { if (typeof r.threshold !== "number" || !Number.isFinite(r.threshold) || r.threshold < RISK_LIMITS.threshold.min || r.threshold > RISK_LIMITS.threshold.max) return { ok: false, message: `${id}: threshold is out of range.` }; cur.threshold = r.threshold; }
    if (r.severity !== undefined) { if (r.severity !== "warning" && r.severity !== "critical") return { ok: false, message: `${id}: severity must be warning or critical.` }; cur.severity = r.severity; }
    if (r.minSample !== undefined) { if (!Number.isInteger(r.minSample) || (r.minSample as number) < RISK_LIMITS.minSample.min || (r.minSample as number) > RISK_LIMITS.minSample.max) return { ok: false, message: `${id}: minSample is out of range.` }; cur.minSample = r.minSample as number; }
    if (r.ageDays !== undefined) { if (!RISK_RULES[id as RiskRuleId].usesAgeDays) return { ok: false, message: `${id}: has no age setting.` }; if (!Number.isInteger(r.ageDays) || (r.ageDays as number) < RISK_LIMITS.ageDays.min || (r.ageDays as number) > RISK_LIMITS.ageDays.max) return { ok: false, message: `${id}: ageDays is out of range.` }; cur.ageDays = r.ageDays as number; }
  }
  return { ok: true, config: cfg };
}

// ---------- inputs ----------

export type RiskIssue = { key: string; priority: string | null; assigneeId: number | null; created: Ymd | null; resolved: Ymd | null; workflow: "done" | "in_progress" | "backlog"; blocked: boolean | null };
export type SprintFacts = { id: number; name: string; endDate: Ymd; committedPoints: number | null; carryOverPoints: number | null; addedPoints: number | null; evidence: "observed" | "reconstructed" | "inferred" | "incomplete" | "unavailable" };

export type RiskInputs = {
  asOf: Ymd;
  squad: string;
  /** The viewer can see every issue, including unassigned ones. */
  seesUnassigned: boolean;
  wip: { issues: number; assignees: number; topSharePct: number | null };
  /** Active issues of the squad. Only keys and flags: the evidence names issues, never people. */
  active: RiskIssue[];
  blockedSignal: boolean;
  /** Weekly open counts of high-priority issues, oldest first (at least 5 points for the rule to run); empty when unavailable. */
  highPriorityOpen: number[];
  sprints: SprintFacts[];
  forecast: { status: "ok" | "insufficient_data"; outlook: "fits_all_scenarios" | "fits_typical" | "needs_best_case" | "exceeds_all_scenarios" | null; sprintName: string | null; reasons: string[] } | null;
  dataAgeHours: number | null;
  issuesInScope: number;
};

export const CRITICAL_PRIORITIES = ["highest", "critical", "blocker"];
export const HIGH_PRIORITIES = ["highest", "critical", "blocker", "high"];
export const isCritical = (p: string | null) => !!p && CRITICAL_PRIORITIES.includes(p.trim().toLowerCase());

export type RiskFinding = {
  ruleId: RiskRuleId;
  title: string;
  /** breached: over the limit. approaching: at least 80 % of the limit. ok: clear. unknown: could not be judged (never shown as green). */
  status: "breached" | "approaching" | "ok" | "unknown";
  severity: RiskSeverity;
  scope: { type: "squad"; name: string };
  value: number | null;
  threshold: number;
  unit: RiskRuleDef["unit"];
  evaluationPeriod: string;
  explanation: string;
  /** Supporting data. Issue keys only (never names); capped at 10. */
  evidence: { issueKeys: string[]; facts: Record<string, string | number | null> };
  dataFreshness: { asOf: Ymd; dataAgeHours: number | null };
  recommendation: string;
  /** One live record per rule per scope. */
  dedupeKey: string;
};

export const APPROACHING = 0.8;
const r2 = (n: number) => Math.round(n * 100) / 100;

function base(def: RiskRuleDef, cfg: RuleConfig, i: RiskInputs, period: string) {
  return { ruleId: def.id, title: def.title, scope: { type: "squad" as const, name: i.squad }, threshold: cfg.threshold, unit: def.unit, evaluationPeriod: period, dataFreshness: { asOf: i.asOf, dataAgeHours: i.dataAgeHours }, recommendation: def.recommendation, dedupeKey: `${def.id}|squad|${i.squad}` };
}
function unknown(def: RiskRuleDef, cfg: RuleConfig, i: RiskInputs, period: string, why: string): RiskFinding {
  return { ...base(def, cfg, i, period), status: "unknown", severity: "unknown", value: null, explanation: `Cannot be judged: ${why}`, evidence: { issueKeys: [], facts: {} } };
}
function judge(def: RiskRuleDef, cfg: RuleConfig, i: RiskInputs, period: string, value: number, text: string, evidence: RiskFinding["evidence"], severityOverride?: Severity): RiskFinding {
  const breached = value >= cfg.threshold;
  const approaching = !breached && cfg.threshold > 0 && value >= cfg.threshold * APPROACHING;
  return {
    ...base(def, cfg, i, period), value: r2(value),
    status: breached ? "breached" : approaching ? "approaching" : "ok",
    severity: breached ? (severityOverride ?? cfg.severity) : approaching ? "informational" : "unknown",
    explanation: breached ? `${text}, which reaches the limit of ${cfg.threshold}.` : `${text}; the limit is ${cfg.threshold}.`,
    evidence,
  };
}
const sample = (keys: string[]) => keys.slice().sort().slice(0, 10);

/** Evaluate every ENABLED rule. A disabled rule produces nothing; an enabled rule whose data is missing produces an "unknown" finding. */
export function evaluateRisks(i: RiskInputs, config: RiskConfig): RiskFinding[] {
  const out: RiskFinding[] = [];
  for (const id of RISK_RULE_IDS) {
    const cfg = config.rules[id];
    if (!cfg.enabled) continue;
    const def = RISK_RULES[id];
    switch (id) {
      case "excessive_wip": {
        const p = "current";
        if (i.wip.issues < cfg.minSample || i.wip.assignees === 0) { out.push(unknown(def, cfg, i, p, `fewer than ${cfg.minSample} issues are in progress (${i.wip.issues}).`)); break; }
        out.push(judge(def, cfg, i, p, i.wip.issues / i.wip.assignees, `${i.wip.issues} issues in progress across ${i.wip.assignees} people`, { issueKeys: [], facts: { inProgress: i.wip.issues, people: i.wip.assignees } }));
        break;
      }
      case "aging_blocked_work": {
        const p = `active issues, age >= ${cfg.ageDays ?? 14} days`;
        if (!i.blockedSignal) { out.push(unknown(def, cfg, i, p, "the data has no blocked signal (no Blocked status and no 'blocks' links).")); break; }
        const days = cfg.ageDays ?? 14;
        const old = i.active.filter((x) => x.blocked === true && x.created && daysBetween(x.created, i.asOf) >= days);
        out.push(judge(def, cfg, i, p, old.length, `${old.length} blocked issue(s) created at least ${days} days ago`, { issueKeys: sample(old.map((x) => x.key)), facts: { blockedActive: i.active.filter((x) => x.blocked === true).length, ageDays: days } }));
        break;
      }
      case "capacity_shortfall": {
        const p = i.forecast?.sprintName ?? "next sprint";
        if (!i.forecast) { out.push(unknown(def, cfg, i, p, "there is no future or active sprint for this squad.")); break; }
        if (i.forecast.status !== "ok" || !i.forecast.outlook) { out.push(unknown(def, cfg, i, p, `the forecast has insufficient data (${i.forecast.reasons[0] ?? "no reason given"}).`)); break; }
        const rank = { fits_all_scenarios: 0, fits_typical: 0, needs_best_case: 1, exceeds_all_scenarios: 2 }[i.forecast.outlook];
        const f = judge(def, cfg, i, p, rank, `Forecast outlook for ${p} is "${i.forecast.outlook.replace(/_/g, " ")}"`, { issueKeys: [], facts: { outlook: i.forecast.outlook } }, rank === 2 ? "critical" : "warning");
        // Fixed mapping, so the threshold is the level (1 = needs best case, 2 = exceeds all); an "approaching" band does not apply.
        out.push(rank >= cfg.threshold ? f : { ...f, status: "ok", severity: "unknown", explanation: `${f.explanation.replace(/; the limit is.*$/, "")}; below the limit of ${cfg.threshold}.` });
        break;
      }
      case "concentrated_ownership": {
        const p = "current";
        if (i.wip.issues < cfg.minSample || i.wip.topSharePct === null) { out.push(unknown(def, cfg, i, p, `fewer than ${cfg.minSample} issues are in progress.`)); break; }
        out.push(judge(def, cfg, i, p, i.wip.topSharePct, `One person holds ${i.wip.topSharePct}% of ${i.wip.issues} in-progress issues`, { issueKeys: [], facts: { inProgress: i.wip.issues, largestSharePct: i.wip.topSharePct } }));
        break;
      }
      case "persistent_carry_over":
      case "repeated_scope_increase": {
        const carry = id === "persistent_carry_over";
        const usable = i.sprints.filter((s) => s.committedPoints != null && s.committedPoints > 0 && (carry ? s.carryOverPoints : s.addedPoints) != null && s.evidence !== "incomplete" && s.evidence !== "unavailable").sort((a, b) => (a.endDate < b.endDate ? 1 : -1));
        const n = cfg.minSample;
        const p = `last ${n} closed sprints`;
        if (usable.length < n) { out.push(unknown(def, cfg, i, p, `only ${usable.length} closed sprint(s) have reliable history; ${n} are needed.`)); break; }
        const recent = usable.slice(0, n);
        const limit = id === "persistent_carry_over" ? RISK_RULES.persistent_carry_over.defaults.threshold : RISK_RULES.repeated_scope_increase.defaults.threshold;
        const pctLimit = cfg.threshold > 0 ? cfg.threshold : limit;
        const over = recent.filter((s) => (((carry ? s.carryOverPoints : s.addedPoints) as number) / (s.committedPoints as number)) * 100 >= pctLimit);
        // value = sprints over the limit out of N; the rule is breached only when ALL N are over (persistent / repeated).
        const f = judge(def, { ...cfg, threshold: n }, i, p, over.length, `${over.length} of the last ${n} closed sprints had ${carry ? "carry-over" : "points added after start"} of at least ${pctLimit}% of committed points`, { issueKeys: [], facts: { sprints: recent.map((s) => s.name).join(", "), limitPct: pctLimit } });
        out.push({ ...f, threshold: pctLimit, unit: "percent", status: over.length >= n ? "breached" : "ok", severity: over.length >= n ? cfg.severity : "unknown" });
        break;
      }
      case "high_priority_backlog_growth": {
        const p = "last 4 weeks";
        const s = i.highPriorityOpen;
        if (s.length < 5) { out.push(unknown(def, cfg, i, p, "there are not enough weekly points to judge a trend.")); break; }
        const tail = s.slice(-5);
        const rising = tail.every((v, k) => k === 0 || v > tail[k - 1]);
        const last = tail[tail.length - 1];
        const f = judge(def, cfg, i, p, last, `${last} high-priority issues open; ${rising ? "rising in each of the last 4 weeks" : "not rising every week"}`, { issueKeys: [], facts: { weeklyOpen: tail.join(" -> ") } });
        out.push(rising ? f : { ...f, status: "ok", severity: "unknown" });
        break;
      }
      case "unassigned_critical_issues": {
        const p = "current";
        if (!i.seesUnassigned) { out.push(unknown(def, cfg, i, p, "unassigned issues are not visible with your access, so this cannot be judged.")); break; }
        const hits = i.active.filter((x) => x.assigneeId === null && isCritical(x.priority));
        out.push(judge(def, cfg, i, p, hits.length, `${hits.length} active critical issue(s) have no assignee`, { issueKeys: sample(hits.map((x) => x.key)), facts: {} }));
        break;
      }
      case "stale_source_data": {
        const p = "now";
        if (i.issuesInScope === 0 || i.dataAgeHours === null) { out.push(unknown(def, cfg, i, p, "no issue in scope has a recorded update time.")); break; }
        out.push(judge(def, cfg, i, p, i.dataAgeHours, `Jira data in scope was last written ${Math.round(i.dataAgeHours)} hours ago`, { issueKeys: [], facts: { issuesInScope: i.issuesInScope } }));
        break;
      }
    }
  }
  return out;
}

function daysBetween(a: Ymd, b: Ymd): number {
  return Math.floor((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** Does this finding need a live record (breached or approaching), or may an existing record be closed (ok), or left alone (unknown)? */
export function recordAction(f: RiskFinding): "raise" | "clear" | "keep" {
  return f.status === "breached" ? "raise" : f.status === "ok" ? "clear" : "keep";
}
