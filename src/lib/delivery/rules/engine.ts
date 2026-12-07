import { median, type Dataset } from "../types";
import type { Avail } from "../flow/link";

// Phase 5D delivery rules. Pure and deterministic: a function of explicit inputs, the configuration and the as-of instant (no database, clock or
// randomness). Findings have the SAME shape as Phase 4's RiskFinding so the Phase 4 persistence and lifecycle (src/lib/risks/store.ts) are reused.
// A rule runs only when it is ENABLED and its evidence exists; otherwise the result is UNKNOWN, never a reassuring "ok". Rules state what was
// MEASURED against what LIMIT; they never attribute a cause, and every recommendation is a prompt to investigate.

export type Severity = "warning" | "critical";
export type DeliveryUnit = "hours" | "count" | "percent";

export const DELIVERY_RULE_IDS = [
  "delivery_long_review_wait",
  "delivery_aging_unmerged_prs",
  "delivery_repeated_pipeline_failures",
  "delivery_pipeline_duration_increase",
  "delivery_deployment_delay",
  "delivery_high_change_failure_rate",
  "delivery_long_recovery",
  "delivery_throughput_decline",
  "delivery_stale_source_data",
] as const;
export type DeliveryRuleId = (typeof DELIVERY_RULE_IDS)[number];

export type DeliveryRuleConfig = { enabled: boolean; threshold: number; severity: Severity; minSample: number; windowDays?: number; ageDays?: number; consecutiveFailures?: number };

export type DeliveryRuleDef = {
  id: DeliveryRuleId;
  title: string;
  description: string;
  unit: DeliveryUnit;
  /** The exact formula, rendered by the UI. */
  formula: string;
  /** The evidence the rule needs; without it the result is Unknown. */
  requires: string;
  interpretation: string;
  limitation: string;
  recommendation: string;
  datasets: readonly Dataset[];
  usesWindowDays?: boolean;
  usesAgeDays?: boolean;
  usesConsecutive?: boolean;
  defaults: DeliveryRuleConfig;
};

export const DELIVERY_RULES: Record<DeliveryRuleId, DeliveryRuleDef> = {
  delivery_long_review_wait: {
    id: "delivery_long_review_wait", title: "Long review wait", unit: "hours", datasets: ["pull_requests"], usesWindowDays: true,
    description: "Pull requests wait a long time for their first review.",
    formula: "median over PRs opened in the window that have a first qualifying review of (first review time - PR opened time), in hours; breached when median >= threshold. Open non-draft PRs still awaiting review are listed as evidence, not counted in the median.",
    requires: "Pull request data with review events for the repository, and at least minSample PRs opened in the window that have a first qualifying review (a non-bot review or comment by someone other than the author).",
    interpretation: "Review requests are typically answered slowly in this repository. It does not say why, and it says nothing about any person.",
    limitation: "PRs with no review yet are not in the median (they are listed separately). Review requests and working hours are not modelled.",
    recommendation: "Prompt to investigate: look at the PRs awaiting review and ask the team whether review ownership, notification or working-hours overlap explains the wait.",
    defaults: { enabled: false, threshold: 24, severity: "warning", minSample: 5, windowDays: 30 },
  },
  delivery_aging_unmerged_prs: {
    id: "delivery_aging_unmerged_prs", title: "Aging unmerged pull requests", unit: "count", datasets: ["pull_requests"], usesAgeDays: true,
    description: "Open, non-draft pull requests that have been open for a long time.",
    formula: "count of open, non-draft PRs whose age (as-of - opened time) is at least ageDays; breached when count >= threshold. PRs whose draft state is unknown are not counted and are reported.",
    requires: "Pull request data for the repository (a fetched pull request dataset; every open PR is examined, so minSample is not used by this rule).",
    interpretation: "Some changes have been waiting a long time. Age is time since opening, not time without activity.",
    limitation: "A long-lived PR can be intentional (long-running work, waiting on a release). With partial pull request coverage some open PRs may be missing from the count.",
    recommendation: "Prompt to investigate: open the listed PRs and check whether each is still wanted, blocked, or waiting on someone.",
    defaults: { enabled: false, threshold: 3, severity: "warning", minSample: 1, ageDays: 14 },
  },
  delivery_repeated_pipeline_failures: {
    id: "delivery_repeated_pipeline_failures", title: "Repeated pipeline failures", unit: "percent", datasets: ["pipelines"], usesWindowDays: true, usesConsecutive: true,
    description: "A large share of completed pipeline attempts fail, or one workflow fails repeatedly in a row on the default branch.",
    formula: "failure rate = (failure + timed_out) / (success + failure + timed_out) over completed attempts of the repository's workflows in the window, in percent; breached when rate >= threshold and attempts >= minSample, OR when one workflow has >= consecutiveFailures failed completed runs in a row (latest first) on the default branch. Cancelled, skipped and neutral runs are ignored.",
    requires: "Pipeline run data for the repository; at least minSample completed attempts for the rate (the consecutive check needs the repository's default branch).",
    interpretation: "Pipelines fail often. A failed pipeline is never treated as an incident, and the rule says nothing about why runs fail.",
    limitation: "Every attempt counts, so retries of one flaky run each count. Failures can be test, infrastructure or configuration related; that is not known here.",
    recommendation: "Prompt to investigate: review the failing workflows' recent runs to see whether the failures share a job, a time or an environment.",
    defaults: { enabled: false, threshold: 30, severity: "warning", minSample: 10, windowDays: 14, consecutiveFailures: 5 },
  },
  delivery_pipeline_duration_increase: {
    id: "delivery_pipeline_duration_increase", title: "Pipeline duration increase", unit: "percent", datasets: ["pipelines"], usesWindowDays: true,
    description: "Completed pipelines take noticeably longer than in the previous equal-length window.",
    formula: "increase = (median duration in the window - median duration in the previous equal-length window) / previous median * 100, over completed attempts with a start and completion time; breached when increase >= threshold and both windows have >= minSample attempts.",
    requires: "Pipeline runs with start and completion times in both windows, at least minSample each.",
    interpretation: "Pipelines are slower than they were. It does not say which job or why.",
    limitation: "Mix of workflows can change the median without any single workflow getting slower.",
    recommendation: "Prompt to investigate: compare the slowest recent runs with earlier ones, job by job, to see where the time went.",
    defaults: { enabled: false, threshold: 25, severity: "warning", minSample: 10, windowDays: 14 },
  },
  delivery_deployment_delay: {
    id: "delivery_deployment_delay", title: "Merge to production delay", unit: "hours", datasets: ["pull_requests", "deployments"], usesWindowDays: true,
    description: "Merged changes take a long time to reach production.",
    formula: "median over PRs merged in the window that have a production deployment of (first production success time - merge time), in hours; breached when median >= threshold. PRs without a production deployment association are excluded and counted, never given a zero or the merge time.",
    requires: "A configured production environment (setting delivery.environments.config), deployment data, and at least minSample merged PRs with an associated production deployment.",
    interpretation: "Changes sit between merge and production. It does not say whether that is a release cadence, an approval step or something else.",
    limitation: "Only changes with evidence are measured; changes not yet deployed are excluded, which can understate the delay.",
    recommendation: "Prompt to investigate: compare merge times with the production deployment times of the listed changes and ask how releases are scheduled.",
    defaults: { enabled: false, threshold: 72, severity: "warning", minSample: 5, windowDays: 30 },
  },
  delivery_high_change_failure_rate: {
    id: "delivery_high_change_failure_rate", title: "High change failure rate", unit: "percent", datasets: ["deployments", "incidents"], usesWindowDays: true,
    description: "A large share of production deployments failed or are linked to an incident.",
    formula: "CFR = failed production deployments / production deployments with a terminal status, in percent, over deployments created in the window; failed = latest terminal status is failure or error, OR a qualifying incident link exists. Breached when CFR >= threshold and deployments >= minSample.",
    requires: "A configured production environment, deployment data, AND incident coverage (without an incident source CFR is Unknown), and at least minSample production deployments with a terminal status.",
    interpretation: "Many production deployments ended badly or were followed by a linked incident. Only explicit incident links count; time-window candidates do not.",
    limitation: "Quality of incident-to-deployment links decides the figure. Rollback intent is not inferred.",
    recommendation: "Prompt to investigate: open the failed deployments and linked incidents and ask what they have in common before drawing any conclusion.",
    defaults: { enabled: false, threshold: 15, severity: "warning", minSample: 5, windowDays: 30 },
  },
  delivery_long_recovery: {
    id: "delivery_long_recovery", title: "Long recovery time", unit: "hours", datasets: ["incidents"], usesWindowDays: true, usesAgeDays: true,
    description: "Incidents take long to resolve, or an incident has stayed unresolved for a long time.",
    formula: "median of (resolved time - opened time) in hours over incidents attributed to the repository that were opened in the window and are resolved; breached when median >= threshold (completed >= minSample), OR when any incident is still unresolved after ageDays. Unresolved incidents are censored: never counted as zero or as recovered.",
    requires: "Incident data attributed to the repository (incident repository or a qualifying link to its production deployment). At least minSample completed recoveries for the median; an unresolved incident older than ageDays is enough for a breach.",
    interpretation: "Recovery is slow, or an incident is still open. It does not say why.",
    limitation: "Incident timestamps are only as accurate as the incident tool; unresolved incidents may simply not have been closed in the tool.",
    recommendation: "Prompt to investigate: check the unresolved incidents first (are they still active?), then compare the slowest recoveries.",
    defaults: { enabled: false, threshold: 24, severity: "warning", minSample: 3, windowDays: 90, ageDays: 3 },
  },
  delivery_throughput_decline: {
    id: "delivery_throughput_decline", title: "Throughput decline", unit: "percent", datasets: ["pull_requests"], usesWindowDays: true,
    description: "Fewer pull requests merged than in the previous equal-length window.",
    formula: "decline = (merged PRs in the previous window - merged PRs in the window) / merged PRs in the previous window * 100; breached when decline >= threshold and both windows have >= minSample merged PRs.",
    requires: "Pull request data covering both windows, at least minSample merged PRs in each.",
    interpretation: "Fewer changes were merged. Volume can fall for good reasons (holidays, larger changes, planned work); it is not a measure of effort or of any person.",
    limitation: "Counts merged PRs only; PR size and content are ignored. A window with fewer than minSample merges is not evaluated.",
    recommendation: "Prompt to investigate: compare the two windows for holidays, release freezes or changes in how work is split before drawing any conclusion.",
    defaults: { enabled: false, threshold: 30, severity: "warning", minSample: 5, windowDays: 14 },
  },
  delivery_stale_source_data: {
    id: "delivery_stale_source_data", title: "Stale or missing source data", unit: "hours", datasets: ["pull_requests", "pipelines", "deployments", "incidents"],
    description: "A delivery dataset was fetched too long ago, never fetched, or its last fetch failed.",
    formula: "hours since the last successful fetch (coverage last_success_at) of each of pull requests, pipelines, deployments and incidents; breached when any dataset is older than threshold hours, was never fetched, or its coverage is failed or unavailable. The value is the oldest age among datasets that have one.",
    requires: "None: missing coverage is itself the finding. Missing coverage is never healthy.",
    interpretation: "Every other delivery figure is only as current as this.",
    limitation: "Measures the last successful fetch, not whether the source changed. A repository with no incident source always reports incidents as missing.",
    recommendation: "Prompt to investigate: check Settings, Data Health and the delivery ingestion runs for the listed datasets.",
    defaults: { enabled: false, threshold: 48, severity: "warning", minSample: 1 },
  },
};

export type DeliveryRulesConfig = { rules: Record<DeliveryRuleId, DeliveryRuleConfig> };
export const defaultDeliveryConfig = (): DeliveryRulesConfig => ({ rules: Object.fromEntries(DELIVERY_RULE_IDS.map((id) => [id, { ...DELIVERY_RULES[id].defaults }])) as Record<DeliveryRuleId, DeliveryRuleConfig> });
export const DELIVERY_LIMITS = { threshold: { min: 0, max: 100000 }, minSample: { min: 1, max: 1000 }, windowDays: { min: 1, max: 180 }, ageDays: { min: 1, max: 730 }, consecutiveFailures: { min: 2, max: 100 } } as const;
export const DELIVERY_RULES_KEY = "delivery.rules.config";

const intIn = (v: unknown, l: { min: number; max: number }) => Number.isInteger(v) && (v as number) >= l.min && (v as number) <= l.max;

export function parseDeliveryConfig(raw: unknown): { ok: true; config: DeliveryRulesConfig } | { ok: false; message: string } {
  const cfg = defaultDeliveryConfig();
  if (raw === undefined || raw === null) return { ok: true, config: cfg };
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, message: "Expected an object." };
  const rules = (raw as { rules?: unknown }).rules;
  if (rules === undefined) return { ok: true, config: cfg };
  if (typeof rules !== "object" || rules === null || Array.isArray(rules)) return { ok: false, message: "rules must be an object." };
  for (const [id, v] of Object.entries(rules)) {
    if (!(DELIVERY_RULE_IDS as readonly string[]).includes(id)) return { ok: false, message: `Unknown rule ${id}.` };
    if (typeof v !== "object" || v === null || Array.isArray(v)) return { ok: false, message: `${id}: expected an object.` };
    const def = DELIVERY_RULES[id as DeliveryRuleId];
    const r = v as Record<string, unknown>;
    const cur = cfg.rules[id as DeliveryRuleId];
    for (const k of Object.keys(r)) if (!["enabled", "threshold", "severity", "minSample", "windowDays", "ageDays", "consecutiveFailures"].includes(k)) return { ok: false, message: `${id}: unknown setting ${k}.` };
    if (r.enabled !== undefined) { if (typeof r.enabled !== "boolean") return { ok: false, message: `${id}: enabled must be true or false.` }; cur.enabled = r.enabled; }
    if (r.threshold !== undefined) { if (typeof r.threshold !== "number" || !Number.isFinite(r.threshold) || r.threshold < DELIVERY_LIMITS.threshold.min || r.threshold > DELIVERY_LIMITS.threshold.max) return { ok: false, message: `${id}: threshold is out of range.` }; cur.threshold = r.threshold; }
    if (r.severity !== undefined) { if (r.severity !== "warning" && r.severity !== "critical") return { ok: false, message: `${id}: severity must be warning or critical.` }; cur.severity = r.severity; }
    if (r.minSample !== undefined) { if (!intIn(r.minSample, DELIVERY_LIMITS.minSample)) return { ok: false, message: `${id}: minSample is out of range.` }; cur.minSample = r.minSample as number; }
    if (r.windowDays !== undefined) { if (!def.usesWindowDays) return { ok: false, message: `${id}: has no window setting.` }; if (!intIn(r.windowDays, DELIVERY_LIMITS.windowDays)) return { ok: false, message: `${id}: windowDays is out of range.` }; cur.windowDays = r.windowDays as number; }
    if (r.ageDays !== undefined) { if (!def.usesAgeDays) return { ok: false, message: `${id}: has no age setting.` }; if (!intIn(r.ageDays, DELIVERY_LIMITS.ageDays)) return { ok: false, message: `${id}: ageDays is out of range.` }; cur.ageDays = r.ageDays as number; }
    if (r.consecutiveFailures !== undefined) { if (!def.usesConsecutive) return { ok: false, message: `${id}: has no consecutive-failure setting.` }; if (!intIn(r.consecutiveFailures, DELIVERY_LIMITS.consecutiveFailures)) return { ok: false, message: `${id}: consecutiveFailures is out of range.` }; cur.consecutiveFailures = r.consecutiveFailures as number; }
  }
  return { ok: true, config: cfg };
}

/** Days of history the enabled rules need (two windows for the comparing rules), so the loader reads no more than that. */
export function lookbackDays(config: DeliveryRulesConfig): number {
  let d = 0;
  for (const id of DELIVERY_RULE_IDS) {
    const c = config.rules[id];
    if (!c.enabled) continue;
    d = Math.max(d, (c.windowDays ?? 0) * 2, c.ageDays ?? 0);
  }
  return d;
}

// ---------- inputs ----------

export type CoverageFact = { status: "complete" | "partial" | "failed" | "unavailable" | "none"; lastSuccessAt: Date | null };
export type PrFact = { number: number; state: "open" | "closed" | "merged"; isDraft: boolean | null; createdAt: Date; mergedAt: Date | null; firstReviewAt: Date | null; issueKeys: string[] };
export type RunFact = { workflow: string; branch: string | null; status: string; conclusion: string | null; startedAt: Date | null; completedAt: Date | null };
export type MergedChangeFact = { number: number; mergedAt: Date; /** hours merge -> first production success, null when no evidence */ deployDelayHours: number | null; excludedCode: string | null };
export type DeploymentFact = { id: number; at: Date; terminal: "success" | "failure" | "error" | null; qualifyingIncident: boolean };
export type IncidentFact = { ref: string; openedAt: Date; resolvedAt: Date | null };

export type RepoInputs = {
  repositoryId: number;
  repository: string;
  coverage: Record<Dataset, CoverageFact | null>;
  pullRequests: { avail: Avail; items: PrFact[] };
  pipelines: { avail: Avail; defaultBranch: string | null; runs: RunFact[] };
  /** Merged PRs with their deployment evidence. */
  merges: { avail: Avail; productionConfigured: boolean; items: MergedChangeFact[] };
  deployments: { avail: Avail; productionConfigured: boolean; items: DeploymentFact[] };
  incidents: { avail: Avail; items: IncidentFact[] };
};
export type DeliveryRuleInputs = { repos: RepoInputs[] };

// ---------- findings (same shape as Phase 4's RiskFinding) ----------

export type Ymd = string;
export type DeliveryFinding = {
  ruleId: DeliveryRuleId;
  title: string;
  status: "breached" | "approaching" | "ok" | "unknown";
  severity: "informational" | "warning" | "critical" | "unknown";
  scope: { type: "repository"; name: string };
  value: number | null;
  threshold: number;
  unit: DeliveryUnit;
  evaluationPeriod: string;
  explanation: string;
  evidence: { issueKeys: string[]; facts: Record<string, string | number | null> };
  dataFreshness: { asOf: Ymd; dataAgeHours: number | null };
  recommendation: string;
  dedupeKey: string;
};

export const APPROACHING = 0.8;
const HOUR = 3_600_000, DAY = 86_400_000;
const r2 = (n: number) => Math.round(n * 100) / 100;
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const FAIL = new Set(["failure", "timed_out"]);
const COMPLETED = new Set(["success", "failure", "timed_out"]);
export const scopeName = (repository: string) => repository.slice(0, 100);
export const dedupeKeyFor = (id: DeliveryRuleId, repository: string) => `${id}|repository|${scopeName(repository)}`;

const win = (asOf: Date, days: number) => {
  const end = asOf, start = new Date(asOf.getTime() - days * DAY), prev = new Date(asOf.getTime() - 2 * days * DAY);
  return { start, end, prev };
};
const inRange = (d: Date | null, from: Date, to: Date) => !!d && d >= from && d < to;
const keys = (xs: string[]) => [...new Set(xs)].sort().slice(0, 10);

function ageHours(asOf: Date, repo: RepoInputs, datasets: readonly Dataset[]): number | null {
  let worst: number | null = 0;
  for (const d of datasets) {
    const c = repo.coverage[d];
    if (!c?.lastSuccessAt) return null;
    worst = Math.max(worst ?? 0, Math.max(0, (asOf.getTime() - c.lastSuccessAt.getTime()) / HOUR));
  }
  return worst === null ? null : r2(worst);
}

/** Evaluate every ENABLED rule for every repository. A disabled rule produces nothing; an enabled rule whose evidence is missing produces "unknown". */
export function evaluateDeliveryRules(inputs: DeliveryRuleInputs, config: DeliveryRulesConfig, asOf: Date): DeliveryFinding[] {
  const out: DeliveryFinding[] = [];
  const repos = [...inputs.repos].sort((a, b) => a.repository.localeCompare(b.repository));
  for (const repo of repos) {
    for (const id of DELIVERY_RULE_IDS) {
      const cfg = config.rules[id];
      if (!cfg.enabled) continue;
      out.push(evaluateOne(DELIVERY_RULES[id], cfg, repo, asOf));
    }
  }
  return out;
}

function evaluateOne(def: DeliveryRuleDef, cfg: DeliveryRuleConfig, repo: RepoInputs, asOf: Date): DeliveryFinding {
  const W = cfg.windowDays ?? def.defaults.windowDays ?? 30;
  const w = win(asOf, W);
  const period = def.usesWindowDays ? `${ymd(w.start)} to ${ymd(w.end)} (${W} days)` : "as of now";
  const base = { ruleId: def.id, title: def.title, scope: { type: "repository" as const, name: scopeName(repo.repository) }, threshold: cfg.threshold, unit: def.unit, evaluationPeriod: period, dataFreshness: { asOf: ymd(asOf), dataAgeHours: ageHours(asOf, repo, def.datasets) }, recommendation: def.recommendation, dedupeKey: dedupeKeyFor(def.id, repo.repository) };
  const unknown = (why: string): DeliveryFinding => ({ ...base, status: "unknown", severity: "unknown", value: null, explanation: `Cannot be judged: ${why}`, evidence: { issueKeys: [], facts: {} } });
  const judge = (value: number, text: string, evidence: DeliveryFinding["evidence"], forceBreach = false): DeliveryFinding => {
    const breached = forceBreach || value >= cfg.threshold;
    const approaching = !breached && cfg.threshold > 0 && value >= cfg.threshold * APPROACHING - 1e-9;
    return { ...base, value: r2(value), status: breached ? "breached" : approaching ? "approaching" : "ok", severity: breached ? cfg.severity : approaching ? "informational" : "unknown", explanation: breached ? `${text}, which reaches the limit of ${cfg.threshold}.` : `${text}; the limit is ${cfg.threshold}.`, evidence };
  };
  const need = (a: Avail): string | null => (a.ok ? null : a.reason);

  switch (def.id) {
    case "delivery_long_review_wait": {
      const bad = need(repo.pullRequests.avail);
      if (bad) return unknown(bad);
      const opened = repo.pullRequests.items.filter((p) => inRange(p.createdAt, w.start, w.end));
      const waits = opened.filter((p) => p.firstReviewAt && p.firstReviewAt >= p.createdAt && p.firstReviewAt < asOf).map((p) => (p.firstReviewAt!.getTime() - p.createdAt.getTime()) / HOUR);
      if (waits.length < cfg.minSample) return unknown(`${waits.length} PR(s) opened in the window have a first qualifying review; at least ${cfg.minSample} are needed.`);
      const awaiting = repo.pullRequests.items.filter((p) => p.state === "open" && p.isDraft === false && !p.firstReviewAt && p.createdAt < asOf).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.number - b.number);
      const m = median(waits) as number;
      return judge(m, `Median time to first review is ${r2(m)} hours across ${waits.length} PRs`, { issueKeys: keys(awaiting.flatMap((p) => p.issueKeys)), facts: { prsWithReview: waits.length, openedInWindow: opened.length, openAwaitingReview: awaiting.length, awaitingPrs: awaiting.slice(0, 10).map((p) => `#${p.number}`).join(", ") || null, oldestAwaitingHours: awaiting[0] ? r2((asOf.getTime() - awaiting[0].createdAt.getTime()) / HOUR) : null } });
    }
    case "delivery_aging_unmerged_prs": {
      const bad = need(repo.pullRequests.avail);
      if (bad) return unknown(bad);
      const age = cfg.ageDays ?? 14;
      const open = repo.pullRequests.items.filter((p) => p.state === "open" && p.createdAt < asOf);
      const draftUnknown = open.filter((p) => p.isDraft === null).length;
      const old = open.filter((p) => p.isDraft === false && (asOf.getTime() - p.createdAt.getTime()) / DAY >= age).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.number - b.number);
      return judge(old.length, `${old.length} open non-draft PR(s) are at least ${age} days old`, { issueKeys: keys(old.flatMap((p) => p.issueKeys)), facts: { ageDays: age, openNonDraft: open.filter((p) => p.isDraft === false).length, draftStateUnknown: draftUnknown, oldestPrs: old.slice(0, 10).map((p) => `#${p.number}`).join(", ") || null } });
    }
    case "delivery_repeated_pipeline_failures": {
      const bad = need(repo.pipelines.avail);
      if (bad) return unknown(bad);
      const done = repo.pipelines.runs.filter((r) => r.status === "completed" && r.conclusion && COMPLETED.has(r.conclusion) && r.completedAt);
      const cur = done.filter((r) => inRange(r.completedAt, w.start, w.end));
      const failed = cur.filter((r) => FAIL.has(r.conclusion as string));
      const N = cfg.consecutiveFailures ?? 5;
      let streak = 0, streakWorkflow: string | null = null;
      if (repo.pipelines.defaultBranch) {
        const by = new Map<string, RunFact[]>();
        for (const r of done) if (r.branch === repo.pipelines.defaultBranch && r.completedAt! < asOf) by.set(r.workflow, [...(by.get(r.workflow) ?? []), r]);
        for (const [name, rs] of [...by.entries()].sort(([a], [b]) => a.localeCompare(b))) {
          let s = 0;
          for (const r of rs.sort((a, b) => b.completedAt!.getTime() - a.completedAt!.getTime())) { if (FAIL.has(r.conclusion as string)) s++; else break; }
          if (s > streak) { streak = s; streakWorkflow = name; }
        }
      }
      const streakBreach = repo.pipelines.defaultBranch !== null && streak >= N;
      const perWorkflow = new Map<string, [number, number]>();
      for (const r of cur) { const e = perWorkflow.get(r.workflow) ?? [0, 0]; e[1]++; if (FAIL.has(r.conclusion as string)) e[0]++; perWorkflow.set(r.workflow, e); }
      const wf = [...perWorkflow.entries()].filter(([, [f]]) => f > 0).sort(([a, x], [b, y]) => y[0] - x[0] || a.localeCompare(b)).slice(0, 5).map(([n, [f, t]]) => `${n}: ${f}/${t}`).join("; ") || null;
      const facts = { attempts: cur.length, failures: failed.length, consecutiveFailuresOnDefaultBranch: repo.pipelines.defaultBranch ? streak : null, consecutiveWorkflow: streakWorkflow, failingWorkflows: wf };
      if (cur.length < cfg.minSample) {
        if (streakBreach) return { ...base, status: "breached", severity: cfg.severity, value: null, explanation: `${streak} completed runs of ${streakWorkflow} failed in a row on ${repo.pipelines.defaultBranch}, which reaches the limit of ${N} consecutive failures. The failure rate is not judged: ${cur.length} attempt(s) in the window, ${cfg.minSample} needed.`, evidence: { issueKeys: [], facts } };
        return unknown(`${cur.length} completed attempt(s) in the window; at least ${cfg.minSample} are needed.`);
      }
      const rate = (failed.length / cur.length) * 100;
      const f = judge(rate, `${failed.length} of ${cur.length} completed pipeline attempts failed (${r2(rate)}%)`, { issueKeys: [], facts }, streakBreach);
      return streakBreach && rate < cfg.threshold ? { ...f, explanation: `${streak} completed runs of ${streakWorkflow} failed in a row on ${repo.pipelines.defaultBranch}, which reaches the limit of ${N} consecutive failures. ${failed.length} of ${cur.length} attempts failed (${r2(rate)}%).` } : f;
    }
    case "delivery_pipeline_duration_increase": {
      const bad = need(repo.pipelines.avail);
      if (bad) return unknown(bad);
      const durs = (from: Date, to: Date) => repo.pipelines.runs.filter((r) => r.status === "completed" && r.conclusion && COMPLETED.has(r.conclusion) && r.startedAt && r.completedAt && inRange(r.completedAt, from, to) && r.completedAt >= r.startedAt).map((r) => (r.completedAt!.getTime() - r.startedAt!.getTime()) / 60_000);
      const c = durs(w.start, w.end), p = durs(w.prev, w.start);
      if (c.length < cfg.minSample || p.length < cfg.minSample) return unknown(`${c.length} attempt(s) in the window and ${p.length} in the previous window have durations; at least ${cfg.minSample} are needed in each.`);
      const mc = median(c) as number, mp = median(p) as number;
      if (mp <= 0) return unknown("the previous window's median duration is zero, so a percentage increase is undefined.");
      const pct = ((mc - mp) / mp) * 100;
      return judge(pct, `Median pipeline duration is ${r2(mc)} min against ${r2(mp)} min in the previous ${W} days (${r2(pct)}% change)`, { issueKeys: [], facts: { currentMedianMinutes: r2(mc), previousMedianMinutes: r2(mp), currentAttempts: c.length, previousAttempts: p.length } });
    }
    case "delivery_deployment_delay": {
      const bad = need(repo.pullRequests.avail) ?? need(repo.merges.avail) ?? (repo.merges.productionConfigured ? null : "No production environment is configured, so no deployment can be called a production deployment.");
      if (bad) return unknown(bad);
      const merged = repo.merges.items.filter((m) => inRange(m.mergedAt, w.start, w.end));
      const ev = merged.filter((m) => m.deployDelayHours !== null).map((m) => m.deployDelayHours as number);
      const excluded = merged.length - ev.length;
      if (ev.length < cfg.minSample) return unknown(`${ev.length} merged PR(s) in the window have an associated production deployment (${excluded} excluded without one); at least ${cfg.minSample} are needed.`);
      const m = median(ev) as number;
      return judge(m, `Median merge to production time is ${r2(m)} hours across ${ev.length} changes with deployment evidence (${excluded} merged changes excluded: no production deployment association)`, { issueKeys: [], facts: { changesWithEvidence: ev.length, excludedWithoutAssociation: excluded, mergedInWindow: merged.length } });
    }
    case "delivery_high_change_failure_rate": {
      const bad = need(repo.deployments.avail) ?? (repo.deployments.productionConfigured ? null : "No production environment is configured.") ?? (repo.incidents.avail.ok ? null : `No incident source is connected: change failure rate is Unknown. ${(repo.incidents.avail as { reason: string }).reason}`);
      if (bad) return unknown(bad);
      const items = repo.deployments.items.filter((d) => inRange(d.at, w.start, w.end));
      const terminal = items.filter((d) => d.terminal !== null);
      if (terminal.length < cfg.minSample) return unknown(`${terminal.length} production deployment(s) with a terminal status in the window (${items.length - terminal.length} without); at least ${cfg.minSample} are needed.`);
      const failed = terminal.filter((d) => d.terminal === "failure" || d.terminal === "error" || d.qualifyingIncident);
      const rate = (failed.length / terminal.length) * 100;
      return judge(rate, `${failed.length} of ${terminal.length} production deployments failed or have a qualifying incident link (${r2(rate)}%)`, { issueKeys: [], facts: { productionDeployments: terminal.length, failed: failed.length, failedByStatus: failed.filter((d) => d.terminal === "failure" || d.terminal === "error").length, withQualifyingIncident: failed.filter((d) => d.qualifyingIncident).length, excludedWithoutTerminalStatus: items.length - terminal.length } });
    }
    case "delivery_long_recovery": {
      const bad = need(repo.incidents.avail);
      if (bad) return unknown(bad);
      const age = cfg.ageDays ?? 3;
      const opened = repo.incidents.items.filter((i) => inRange(i.openedAt, w.start, w.end));
      const done = opened.filter((i) => i.resolvedAt && i.resolvedAt >= i.openedAt && i.resolvedAt < asOf).map((i) => (i.resolvedAt!.getTime() - i.openedAt.getTime()) / HOUR);
      const stuck = repo.incidents.items.filter((i) => i.openedAt < asOf && (!i.resolvedAt || i.resolvedAt >= asOf) && (asOf.getTime() - i.openedAt.getTime()) / DAY >= age).sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime() || a.ref.localeCompare(b.ref));
      const unresolvedAll = repo.incidents.items.filter((i) => i.openedAt < asOf && (!i.resolvedAt || i.resolvedAt >= asOf)).length;
      const m = done.length ? (median(done) as number) : null;
      const medianBreach = m !== null && done.length >= cfg.minSample && m >= cfg.threshold;
      const facts = { completedRecoveries: done.length, unresolvedIncidents: unresolvedAll, unresolvedOlderThanAge: stuck.length, ageDays: age, oldestUnresolvedHours: stuck[0] ? r2((asOf.getTime() - stuck[0].openedAt.getTime()) / HOUR) : null };
      if (done.length < cfg.minSample && stuck.length === 0) return unknown(`${done.length} completed recover${done.length === 1 ? "y" : "ies"} in the window; at least ${cfg.minSample} are needed. ${unresolvedAll} unresolved incident(s) are censored and are not counted as recovered.`);
      if (stuck.length > 0 && !medianBreach) {
        const oldest = (asOf.getTime() - stuck[0].openedAt.getTime()) / HOUR;
        return { ...base, status: "breached", severity: cfg.severity, value: r2(oldest), explanation: `${stuck.length} incident(s) have been unresolved for at least ${age} days (oldest ${r2(oldest)} hours). Unresolved incidents are censored, never counted as zero or as recovered.`, evidence: { issueKeys: [], facts } };
      }
      return judge(m as number, `Median recovery time is ${r2(m as number)} hours across ${done.length} resolved incidents${stuck.length ? `; ${stuck.length} incident(s) are also unresolved beyond ${age} days` : ""}`, { issueKeys: [], facts }, medianBreach);
    }
    case "delivery_throughput_decline": {
      const bad = need(repo.pullRequests.avail);
      if (bad) return unknown(bad);
      const merged = repo.pullRequests.items.filter((p) => p.state === "merged");
      const c = merged.filter((p) => inRange(p.mergedAt, w.start, w.end)).length, p = merged.filter((x) => inRange(x.mergedAt, w.prev, w.start)).length;
      if (c < cfg.minSample || p < cfg.minSample) return unknown(`${c} PR(s) merged in the window and ${p} in the previous window; at least ${cfg.minSample} are needed in each.`);
      const decline = ((p - c) / p) * 100;
      return judge(decline, `${c} PRs merged in the last ${W} days against ${p} in the previous ${W} days (${r2(decline)}% decline)`, { issueKeys: [], facts: { mergedInWindow: c, mergedInPreviousWindow: p } });
    }
    case "delivery_stale_source_data": {
      const rows = def.datasets.map((d) => {
        const c = repo.coverage[d];
        const missing = !c || c.status === "none" || c.status === "failed" || c.status === "unavailable" || !c.lastSuccessAt;
        const hours = c?.lastSuccessAt ? Math.max(0, (asOf.getTime() - c.lastSuccessAt.getTime()) / HOUR) : null;
        return { d, missing, hours, state: !c || c.status === "none" ? "never fetched" : c.status === "failed" ? "last fetch failed" : c.status === "unavailable" ? "unavailable" : !c.lastSuccessAt ? "no successful fetch" : "fetched" };
      });
      const problems = rows.filter((r) => r.missing || (r.hours as number) > cfg.threshold);
      const withHours = rows.filter((r) => r.hours !== null).map((r) => r.hours as number);
      const oldest = withHours.length ? Math.max(...withHours) : null;
      const facts: Record<string, string | number | null> = Object.fromEntries(rows.map((r) => [r.d, r.hours === null ? r.state : `${r.state}, ${r2(r.hours)} h ago`]));
      const list = problems.map((r) => `${r.d.replace("_", " ")} (${r.missing ? r.state : `${Math.round(r.hours as number)} h`})`).join(", ");
      if (problems.length) return { ...base, status: "breached", severity: cfg.severity, value: oldest === null ? null : r2(oldest), explanation: `Source data is missing or older than the limit of ${cfg.threshold} hours: ${list}. Missing data is never treated as healthy.`, evidence: { issueKeys: [], facts: { ...facts, datasetsAtFault: problems.map((r) => r.d).join(", ") } }, dataFreshness: { asOf: ymd(asOf), dataAgeHours: oldest === null ? null : r2(oldest) } };
      const f0 = judge(oldest as number, `The oldest dataset was last fetched ${r2(oldest as number)} hours ago`, { issueKeys: [], facts });
      // "older than the limit" is strict: exactly at the limit is not yet stale.
      const f: DeliveryFinding = f0.status === "breached" ? { ...f0, status: "approaching", severity: "informational", explanation: `The oldest dataset was last fetched ${r2(oldest as number)} hours ago; the limit is ${cfg.threshold}.` } : f0;
      return { ...f, dataFreshness: { asOf: ymd(asOf), dataAgeHours: r2(oldest as number) } };
    }
  }
}

/** Does this finding need a live record (breached), may a record be closed (ok), or left alone (unknown/approaching)? Same rule as Phase 4. */
export const recordAction = (f: Pick<DeliveryFinding, "status">): "raise" | "clear" | "keep" => (f.status === "breached" ? "raise" : f.status === "ok" ? "clear" : "keep");

/** Counts of breached and approaching findings by rule and repository (the bottleneck distribution). Unknown and ok contribute nothing. */
export function bottleneckDistribution(items: { ruleId: string; repository: string; status: string }[]): { ruleId: string; repository: string; breached: number; approaching: number }[] {
  const m = new Map<string, { ruleId: string; repository: string; breached: number; approaching: number }>();
  for (const i of items) {
    if (i.status !== "breached" && i.status !== "approaching") continue;
    const k = `${i.ruleId}|${i.repository}`;
    const e = m.get(k) ?? { ruleId: i.ruleId, repository: i.repository, breached: 0, approaching: 0 };
    if (i.status === "breached") e.breached++; else e.approaching++;
    m.set(k, e);
  }
  return [...m.values()].sort((a, b) => a.ruleId.localeCompare(b.ruleId) || a.repository.localeCompare(b.repository));
}
