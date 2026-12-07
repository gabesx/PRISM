// Phase 6D quality risk rules. Pure and deterministic: a function of explicit inputs, the configuration and the as-of instant (no database, clock or
// randomness). Findings have the SAME shape as Phase 4's RiskFinding so the Phase 4 persistence and lifecycle (src/lib/risks/store.ts) are reused.
// Every rule is OFF by default and runs only when it is enabled AND its evidence exists; otherwise the result is UNKNOWN, never a reassuring "ok".
// Rules state what was MEASURED against what LIMIT; they never attribute a cause, and every recommendation is a prompt to investigate.

export type Severity = "warning" | "critical";
export type QualityUnit = "count" | "percent" | "days";

export const QUALITY_RULE_IDS = [
  "quality_unexecuted_critical_regression",
  "quality_unresolved_critical_defects",
  "quality_missing_qa_signoff",
  "quality_incomplete_requirement_coverage",
  "quality_high_blocked_tests",
  "quality_stale_regression_evidence",
  "quality_rising_production_escapes",
  "quality_incomplete_defect_classification",
  "quality_missing_release_evidence",
] as const;
export type QualityRuleId = (typeof QUALITY_RULE_IDS)[number];

export type QualityRuleConfig = { enabled: boolean; threshold: number; severity: Severity; minSample: number; windowDays?: number };

export type QualityRuleDef = {
  id: QualityRuleId; title: string; description: string; unit: QualityUnit;
  /** The exact formula, rendered by the UI. */
  formula: string; requires: string; interpretation: string; limitation: string; recommendation: string;
  usesMinSample: boolean; usesWindowDays: boolean;
  defaults: QualityRuleConfig;
};

export const QUALITY_RULES: Record<QualityRuleId, QualityRuleDef> = {
  quality_unexecuted_critical_regression: {
    id: "quality_unexecuted_critical_regression", title: "Regression tests not executed", unit: "count", usesMinSample: true, usesWindowDays: false,
    description: "Planned regression tests of the release that were neither executed, blocked nor skipped in the latest regression snapshot of its Test Completion Report.",
    formula: "not executed = planned - executed - blocked - skipped, from the latest regression snapshot at or before the as-of date (executed = executed, or passed + failed when only those are stated); breached when not executed >= threshold and planned >= minSample.",
    requires: "A regression snapshot that states planned, executed (or passed and failed), blocked and skipped counts, visible to an unrestricted viewer.",
    interpretation: "Some planned regression tests have no recorded outcome. The system does not know which tests are critical, so this rule says only that regression tests were not executed; it does not say that critical ones were missed.",
    limitation: "Criticality of an individual test is not available. Counts are typed into a report by a person. Without a regression snapshot the rule is Unknown.",
    recommendation: "Prompt to investigate: open the Test Completion Report and check which planned regression tests have no recorded outcome and whether that is intended.",
    defaults: { enabled: false, threshold: 1, severity: "warning", minSample: 1 },
  },
  quality_unresolved_critical_defects: {
    id: "quality_unresolved_critical_defects", title: "Unresolved critical defects", unit: "count", usesMinSample: false, usesWindowDays: false,
    description: "Open defects of the release whose severity an administrator mapped as critical.",
    formula: "count of defects associated with the release that are open (status category not Done, not cancelled) and whose severity is mapped as critical; breached when count >= threshold.",
    requires: "A defect issue type and at least one critical severity name mapped on the Sources page.",
    interpretation: "Defects the organisation itself calls critical are still open for this release.",
    limitation: "Association with the release comes from a fix version, a link or an explicit statement. Without a severity mapping the rule is Unknown. A truncated defect set can only raise, never clear, this rule.",
    recommendation: "Prompt to investigate: review each listed defect with its owner and decide whether it still applies to this release.",
    defaults: { enabled: false, threshold: 1, severity: "critical", minSample: 1 },
  },
  quality_missing_qa_signoff: {
    id: "quality_missing_qa_signoff", title: "Missing QA sign-off", unit: "count", usesMinSample: false, usesWindowDays: false,
    description: "The release's linked Test Completion Report records no sign-off that is Approved or Approved with conditions.",
    formula: "value = 1 when the linked report has no sign-off with decision Approved or Approved with conditions, otherwise 0; breached when value >= threshold.",
    requires: "A Test Completion Report linked to the release, visible to an unrestricted viewer.",
    interpretation: "QA has not recorded an approval. A sign-off is QA's decision, not release approval, and an issue being Done is never read as QA approval.",
    limitation: "Without a linked report, or for a restricted viewer, the rule is Unknown.",
    recommendation: "Prompt to investigate: check with QA whether sign-off is pending, withheld or simply not yet recorded.",
    defaults: { enabled: false, threshold: 1, severity: "warning", minSample: 1 },
  },
  quality_incomplete_requirement_coverage: {
    id: "quality_incomplete_requirement_coverage", title: "Incomplete requirement coverage", unit: "percent", usesMinSample: true, usesWindowDays: false,
    description: "A large share of the release's eligible requirements have no executed test evidence.",
    formula: "share = (eligible requirements with no evidence + planned only) / eligible requirements, in percent; breached when share >= threshold and eligible >= minSample. Executed means the Test Execution activity is complete in Jira, not that tests passed.",
    requires: "Materialised requirement evidence for the release (test executions linked to its requirements).",
    interpretation: "Part of the release's scope has not been exercised by an executed test execution.",
    limitation: "Evidence comes from Jira links, not test results. Evidence outside the viewer's visibility does not count. With no evidence data the rule is Unknown, not 100%.",
    recommendation: "Prompt to investigate: open the coverage page for this release and review the requirements without executed evidence.",
    defaults: { enabled: false, threshold: 25, severity: "warning", minSample: 5 },
  },
  quality_high_blocked_tests: {
    id: "quality_high_blocked_tests", title: "High share of blocked tests", unit: "percent", usesMinSample: true, usesWindowDays: false,
    description: "A large share of the planned tests in the latest report snapshot are blocked.",
    formula: "share = blocked / planned of the latest execution snapshot at or before the as-of date, in percent; breached when share >= threshold and planned >= minSample.",
    requires: "A report snapshot stating planned and blocked counts, visible to an unrestricted viewer.",
    interpretation: "Many planned tests could not be run. It does not say what blocks them.",
    limitation: "Counts are typed into a report by a person. Zero planned tests is Unknown, not 0%.",
    recommendation: "Prompt to investigate: ask the test owners what is blocking these tests and whether the blockers are known.",
    defaults: { enabled: false, threshold: 10, severity: "warning", minSample: 10 },
  },
  quality_stale_regression_evidence: {
    id: "quality_stale_regression_evidence", title: "Stale regression evidence", unit: "days", usesMinSample: false, usesWindowDays: false,
    description: "The latest regression snapshot of the release's report is old.",
    formula: "days = whole days from the date of the latest regression snapshot to the as-of date; breached when days > threshold (strictly greater). Missing evidence is Unknown, not stale.",
    requires: "At least one regression snapshot, visible to an unrestricted viewer.",
    interpretation: "The last recorded regression result may not reflect the current state of the release.",
    limitation: "The snapshot date is when a person recorded the figures. A release with no regression snapshot is Unknown.",
    recommendation: "Prompt to investigate: check whether regression has been re-run since and whether the report needs updating.",
    defaults: { enabled: false, threshold: 30, severity: "warning", minSample: 1 },
  },
  quality_rising_production_escapes: {
    id: "quality_rising_production_escapes", title: "Rising production escapes", unit: "count", usesMinSample: true, usesWindowDays: true,
    description: "More confirmed production escapes were recorded for the release in the recent window than in the equal window before it.",
    formula: "increase = escapes in the last windowDays days - escapes in the windowDays days before that; an escape is a defect associated with the release and classified (with written evidence) as a confirmed production escape of it, dated by the defect's creation. Breached when increase >= threshold and the release's defects in both windows >= minSample.",
    requires: "Defect data and classifications; every defect created in the two windows must be classified, otherwise only a breach (never an all-clear) can be stated.",
    interpretation: "Confirmed escapes are accumulating faster than before. It does not say why.",
    limitation: "Only classified escapes are counted. A post-release Jira defect is not assumed to be an escape. Windows are short, so small numbers move a lot.",
    recommendation: "Prompt to investigate: review the classified escapes of this release and what they have in common, without assuming a cause.",
    defaults: { enabled: false, threshold: 2, severity: "warning", minSample: 3, windowDays: 30 },
  },
  quality_incomplete_defect_classification: {
    id: "quality_incomplete_defect_classification", title: "Incomplete defect classification", unit: "percent", usesMinSample: true, usesWindowDays: false,
    description: "A large share of the release's associated defects have no classification.",
    formula: "share = unclassified defects associated with the release / defects associated with the release, in percent; breached when share >= threshold and defects >= minSample.",
    requires: "A defect issue type mapped, and at least minSample defects associated with the release.",
    interpretation: "Escape and known-defect figures for the release may be understated until defects are classified.",
    limitation: "A truncated defect set can only raise, never clear, this rule.",
    recommendation: "Prompt to investigate: classify the listed defects (stage, production impact, written basis).",
    defaults: { enabled: false, threshold: 25, severity: "warning", minSample: 3 },
  },
  quality_missing_release_evidence: {
    id: "quality_missing_release_evidence", title: "Missing release evidence", unit: "count", usesMinSample: false, usesWindowDays: false,
    description: "The release has no linked report, no test evidence and no associated defects.",
    formula: "missing = number of the three evidence kinds that are absent (a linked Test Completion Report, test execution evidence for its requirements, associated defects); breached when missing >= threshold (default 3: nothing at all). One or two missing is a warning-level finding (approaching), not a breach. This rule does not use the 80% band.",
    requires: "Requirement evidence materialised (otherwise Unknown), a defect type mapped, and an unrestricted viewer to see the linked report.",
    interpretation: "There is no quality evidence for this release in the system. It does not mean the release is untested.",
    limitation: "Evidence outside the viewer's visibility is not counted; restricted viewers get Unknown because the linked report is outside their visibility.",
    recommendation: "Prompt to investigate: confirm whether testing took place and where it is recorded, then link the report or the executions.",
    defaults: { enabled: false, threshold: 3, severity: "warning", minSample: 1 },
  },
};

export type QualityRulesConfig = { rules: Record<QualityRuleId, QualityRuleConfig> };
export const defaultQualityConfig = (): QualityRulesConfig => ({ rules: Object.fromEntries(QUALITY_RULE_IDS.map((id) => [id, { ...QUALITY_RULES[id].defaults }])) as Record<QualityRuleId, QualityRuleConfig> });
export const QUALITY_LIMITS = { threshold: { min: 0, max: 100000 }, minSample: { min: 1, max: 1000 }, windowDays: { min: 1, max: 180 } } as const;
export const QUALITY_RULES_KEY = "quality.rules.config";
export const MAX_RELEASES_PER_EVALUATION = 50;

/** The configuration as stored and audited: only the settings each rule actually has (a rule without a sample size has no minSample to store). */
export function storable(config: QualityRulesConfig): { rules: Record<string, Partial<QualityRuleConfig>> } {
  const rules: Record<string, Partial<QualityRuleConfig>> = {};
  for (const id of QUALITY_RULE_IDS) {
    const def = QUALITY_RULES[id], c = config.rules[id];
    rules[id] = { enabled: c.enabled, threshold: c.threshold, severity: c.severity, ...(def.usesMinSample ? { minSample: c.minSample } : {}), ...(def.usesWindowDays && c.windowDays !== undefined ? { windowDays: c.windowDays } : {}) };
  }
  return { rules };
}

const intIn = (v: unknown, l: { min: number; max: number }) => Number.isInteger(v) && (v as number) >= l.min && (v as number) <= l.max;

/** Strict parse (absent = all rules off, unknown rule ids and unknown settings rejected). */
export function parseQualityConfig(raw: unknown): { ok: true; config: QualityRulesConfig } | { ok: false; message: string } {
  const cfg = defaultQualityConfig();
  if (raw === undefined || raw === null) return { ok: true, config: cfg };
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, message: "Expected an object." };
  const rules = (raw as { rules?: unknown }).rules;
  if (rules === undefined) return { ok: true, config: cfg };
  if (typeof rules !== "object" || rules === null || Array.isArray(rules)) return { ok: false, message: "rules must be an object." };
  for (const [id, v] of Object.entries(rules)) {
    if (!(QUALITY_RULE_IDS as readonly string[]).includes(id)) return { ok: false, message: `Unknown rule ${id}.` };
    if (typeof v !== "object" || v === null || Array.isArray(v)) return { ok: false, message: `${id}: expected an object.` };
    const def = QUALITY_RULES[id as QualityRuleId];
    const r = v as Record<string, unknown>;
    const cur = cfg.rules[id as QualityRuleId];
    for (const k of Object.keys(r)) if (!["enabled", "threshold", "severity", "minSample", "windowDays"].includes(k)) return { ok: false, message: `${id}: unknown setting ${k}.` };
    if (r.enabled !== undefined) { if (typeof r.enabled !== "boolean") return { ok: false, message: `${id}: enabled must be true or false.` }; cur.enabled = r.enabled; }
    if (r.threshold !== undefined) {
      const max = def.unit === "percent" ? 100 : QUALITY_LIMITS.threshold.max;
      if (typeof r.threshold !== "number" || !Number.isFinite(r.threshold) || r.threshold < QUALITY_LIMITS.threshold.min || r.threshold > max) return { ok: false, message: `${id}: threshold is out of range.` };
      cur.threshold = r.threshold;
    }
    if (r.severity !== undefined) { if (r.severity !== "warning" && r.severity !== "critical") return { ok: false, message: `${id}: severity must be warning or critical.` }; cur.severity = r.severity; }
    if (r.minSample !== undefined) {
      if (!def.usesMinSample) return { ok: false, message: `${id}: has no minimum sample setting.` };
      if (!intIn(r.minSample, QUALITY_LIMITS.minSample)) return { ok: false, message: `${id}: minSample is out of range.` };
      cur.minSample = r.minSample as number;
    }
    if (r.windowDays !== undefined) {
      if (!def.usesWindowDays) return { ok: false, message: `${id}: has no window setting.` };
      if (!intIn(r.windowDays, QUALITY_LIMITS.windowDays)) return { ok: false, message: `${id}: windowDays is out of range.` };
      cur.windowDays = r.windowDays as number;
    }
  }
  return { ok: true, config: cfg };
}

// ---------- inputs ----------

export type ReleaseDefectFact = { createdAt: Date | null; classified: boolean; escape: boolean };

/** Everything the rules need to know about ONE release, already limited to what the viewer may see. null counts = the source did not say. */
export type ReleaseFacts = {
  releaseId: number; projectKey: string; name: string;
  /** Hours since the last successful Jira sync (null = none on record). */
  dataAgeHours: number | null;
  regression: { state: "ok" | "none" | "restricted"; takenAt: string | null; planned: number | null; executed: number | null; blocked: number | null; skipped: number | null };
  defects: { available: boolean; criticalMapped: boolean; truncated: boolean; openCritical: number; openCriticalKeys: string[]; associated: number; unclassified: number; items: ReleaseDefectFact[] };
  qa: { state: "restricted" | "no_report" | "report"; approved: boolean };
  requirements: { state: "ok" | "unavailable"; reason: string | null; eligible: number; withoutExecuted: number | null };
  execution: { state: "ok" | "unknown" | "restricted"; reason: string | null; planned: number | null; blocked: number | null };
  evidence: { reportLinked: boolean | null; evidenceRefs: number; associatedDefects: number; coverageReady: boolean };
};
export type QualityRuleInputs = { releases: ReleaseFacts[] };

// ---------- findings (same shape as Phase 4's RiskFinding) ----------

export type Ymd = string;
export type QualityFinding = {
  ruleId: QualityRuleId; title: string;
  status: "breached" | "approaching" | "ok" | "unknown";
  severity: "informational" | "warning" | "critical" | "unknown";
  scope: { type: "release"; name: string };
  value: number | null; threshold: number; unit: QualityUnit; evaluationPeriod: string; explanation: string;
  evidence: { issueKeys: string[]; facts: Record<string, string | number | null> };
  dataFreshness: { asOf: Ymd; dataAgeHours: number | null };
  recommendation: string;
  dedupeKey: string;
};

export const APPROACHING = 0.8;
const DAY = 86_400_000;
const r2 = (n: number) => Math.round(n * 100) / 100;
const ymd = (d: Date) => d.toISOString().slice(0, 10);
export const scopeNameOf = (project: string, version: string) => `${project}: ${version}`.slice(0, 100);
export const dedupeKeyFor = (id: QualityRuleId, releaseId: number) => `${id}|release|${releaseId}`;

/** Days of history the enabled rules need (two windows for the comparing rule). */
export function lookbackDays(config: QualityRulesConfig): number {
  const c = config.rules.quality_rising_production_escapes;
  return c.enabled ? (c.windowDays ?? 30) * 2 : 0;
}

/** Evaluate every ENABLED rule for every release. A disabled rule produces nothing; an enabled rule whose evidence is missing produces "unknown". */
export function evaluateQualityRules(inputs: QualityRuleInputs, config: QualityRulesConfig, asOf: Date): QualityFinding[] {
  const out: QualityFinding[] = [];
  const releases = [...inputs.releases].sort((a, b) => scopeNameOf(a.projectKey, a.name).localeCompare(scopeNameOf(b.projectKey, b.name)) || a.releaseId - b.releaseId);
  for (const rel of releases) {
    for (const id of QUALITY_RULE_IDS) {
      const cfg = config.rules[id];
      if (!cfg.enabled) continue;
      out.push(evaluateOne(QUALITY_RULES[id], cfg, rel, asOf));
    }
  }
  return out;
}

function evaluateOne(def: QualityRuleDef, cfg: QualityRuleConfig, rel: ReleaseFacts, asOf: Date): QualityFinding {
  const W = cfg.windowDays ?? def.defaults.windowDays ?? 30;
  const period = def.usesWindowDays ? `${ymd(new Date(asOf.getTime() - W * DAY))} to ${ymd(asOf)} (${W} days) against the ${W} days before` : "as of now";
  const base = {
    ruleId: def.id, title: def.title, scope: { type: "release" as const, name: scopeNameOf(rel.projectKey, rel.name) }, threshold: cfg.threshold, unit: def.unit, evaluationPeriod: period,
    dataFreshness: { asOf: ymd(asOf), dataAgeHours: rel.dataAgeHours === null ? null : r2(rel.dataAgeHours) }, recommendation: def.recommendation, dedupeKey: dedupeKeyFor(def.id, rel.releaseId),
  };
  const common = { releaseId: rel.releaseId, release: rel.name, project: rel.projectKey };
  const unknown = (why: string): QualityFinding => ({ ...base, status: "unknown", severity: "unknown", value: null, explanation: `Cannot be judged: ${why}`, evidence: { issueKeys: [], facts: {} } });
  const judge = (value: number, text: string, facts: Record<string, string | number | null>, issueKeys: string[] = [], opts: { incomplete?: string } = {}): QualityFinding => {
    const breached = value >= cfg.threshold;
    // Evidence that may be incomplete can raise a finding but never clear it: an all-clear would claim more than is known.
    if (!breached && opts.incomplete) return unknown(opts.incomplete);
    const approaching = !breached && cfg.threshold > 0 && value >= cfg.threshold * APPROACHING - 1e-9;
    return {
      ...base, value: r2(value), status: breached ? "breached" : approaching ? "approaching" : "ok", severity: breached ? cfg.severity : approaching ? "informational" : "unknown",
      explanation: breached ? `${text}, which reaches the limit of ${cfg.threshold}.` : `${text}; the limit is ${cfg.threshold}.`,
      evidence: { issueKeys: [...new Set(issueKeys)].sort().slice(0, 10), facts: { ...common, ...facts } },
    };
  };

  switch (def.id) {
    case "quality_unexecuted_critical_regression": {
      const g = rel.regression;
      if (g.state === "restricted") return unknown("regression snapshots come from Test Completion Reports, which are outside your visibility.");
      if (g.state === "none") return unknown("there is no regression snapshot for this release.");
      if (g.planned === null || g.executed === null || g.blocked === null || g.skipped === null) return unknown("the regression snapshot does not state planned, executed, blocked and skipped counts, so the number not executed is not known.");
      if (g.planned < cfg.minSample) return unknown(`${g.planned} regression test(s) are planned; at least ${cfg.minSample} are needed.`);
      const notRun = g.planned - g.executed - g.blocked - g.skipped;
      if (notRun < 0) return unknown("the regression snapshot's counts add up to more than the planned tests, which is inconsistent.");
      return judge(notRun, `${notRun} regression tests are not executed (planned ${g.planned}, executed ${g.executed}, blocked ${g.blocked}, skipped ${g.skipped}; snapshot ${g.takenAt ?? "date unknown"}). Criticality of a test is not available, so this does not say any of them is critical`, { planned: g.planned, executed: g.executed, blocked: g.blocked, skipped: g.skipped, snapshotDate: g.takenAt, criticalityKnown: "no" });
    }
    case "quality_unresolved_critical_defects": {
      const d = rel.defects;
      if (!d.available) return unknown("no issue type is mapped as a defect.");
      if (!d.criticalMapped) return unknown("no severity is mapped as critical.");
      return judge(d.openCritical, `${d.openCritical} open critical defect(s) are associated with this release`, { associatedDefects: d.associated }, d.openCriticalKeys, d.truncated ? { incomplete: "there are more defects than can be analysed at once, so an absence of critical defects cannot be stated." } : {});
    }
    case "quality_missing_qa_signoff": {
      if (rel.qa.state === "restricted") return unknown("the Test Completion Report is outside your visibility.");
      if (rel.qa.state === "no_report") return unknown("no Test Completion Report is linked to this release.");
      return judge(rel.qa.approved ? 0 : 1, rel.qa.approved ? "The linked report records an Approved or Approved with conditions sign-off" : "The linked report records no Approved or Approved with conditions sign-off", { signoffApproved: rel.qa.approved ? "yes" : "no" });
    }
    case "quality_incomplete_requirement_coverage": {
      const r = rel.requirements;
      if (r.state === "unavailable") return unknown(r.reason ?? "requirement coverage is not available.");
      if (r.withoutExecuted === null) return unknown("test evidence has not been materialised for this release's requirements.");
      if (r.eligible < cfg.minSample) return unknown(`${r.eligible} eligible requirement(s); at least ${cfg.minSample} are needed.`);
      const share = (r.withoutExecuted / r.eligible) * 100;
      return judge(share, `${r.withoutExecuted} of ${r.eligible} eligible requirements (${r2(share)}%) have no executed test evidence`, { eligible: r.eligible, withoutExecutedEvidence: r.withoutExecuted });
    }
    case "quality_high_blocked_tests": {
      const e = rel.execution;
      if (e.state === "restricted") return unknown("test report figures are outside your visibility.");
      if (e.state !== "ok" || e.planned === null) return unknown(e.reason ?? "no report snapshot states planned tests.");
      if (e.blocked === null) return unknown("the snapshot does not state blocked tests.");
      if (e.planned < cfg.minSample) return unknown(`${e.planned} test(s) are planned; at least ${cfg.minSample} are needed.`);
      const share = (e.blocked / e.planned) * 100;
      return judge(share, `${e.blocked} of ${e.planned} planned tests (${r2(share)}%) are blocked`, { planned: e.planned, blocked: e.blocked });
    }
    case "quality_stale_regression_evidence": {
      const g = rel.regression;
      if (g.state === "restricted") return unknown("regression snapshots come from Test Completion Reports, which are outside your visibility.");
      if (g.state === "none" || !g.takenAt) return unknown("there is no regression snapshot for this release, so its age cannot be stated.");
      const days = Math.max(0, Math.floor((Date.parse(`${ymd(asOf)}T00:00:00Z`) - Date.parse(`${g.takenAt}T00:00:00Z`)) / DAY));
      const breached = days > cfg.threshold;
      const approaching = !breached && cfg.threshold > 0 && days >= cfg.threshold * APPROACHING - 1e-9;
      const text = `The latest regression snapshot is ${days} day(s) old (${g.takenAt})`;
      return {
        ...base, value: days, status: breached ? "breached" : approaching ? "approaching" : "ok", severity: breached ? cfg.severity : approaching ? "informational" : "unknown",
        explanation: breached ? `${text}, which is more than the limit of ${cfg.threshold} days.` : `${text}; the limit is ${cfg.threshold} days.`,
        evidence: { issueKeys: [], facts: { ...common, snapshotDate: g.takenAt } },
      };
    }
    case "quality_rising_production_escapes": {
      const d = rel.defects;
      if (!d.available) return unknown("no issue type is mapped as a defect.");
      const cur0 = new Date(asOf.getTime() - W * DAY), prev0 = new Date(asOf.getTime() - 2 * W * DAY);
      const inWin = (x: ReleaseDefectFact, a: Date, b: Date) => !!x.createdAt && x.createdAt >= a && x.createdAt < b;
      const cur = d.items.filter((x) => inWin(x, cur0, asOf)), prev = d.items.filter((x) => inWin(x, prev0, cur0));
      const sample = cur.length + prev.length;
      if (sample < cfg.minSample) return unknown(`${sample} defect(s) of this release were created in the two windows; at least ${cfg.minSample} are needed.`);
      const ce = cur.filter((x) => x.escape).length, pe = prev.filter((x) => x.escape).length;
      const unclassified = [...cur, ...prev].filter((x) => !x.classified).length;
      return judge(ce - pe, `${ce} confirmed production escape(s) in the last ${W} days against ${pe} in the ${W} days before (increase ${ce - pe})`, { windowDays: W, escapesRecent: ce, escapesPrevious: pe, defectsInWindows: sample, unclassifiedInWindows: unclassified }, [],
        d.truncated || unclassified > 0 ? { incomplete: `${unclassified > 0 ? `${unclassified} defect(s) in the windows are unclassified` : "the defect set is truncated"}, so the absence of a rise cannot be asserted.` } : {});
    }
    case "quality_incomplete_defect_classification": {
      const d = rel.defects;
      if (!d.available) return unknown("no issue type is mapped as a defect.");
      if (d.associated < cfg.minSample) return unknown(`${d.associated} defect(s) are associated with this release; at least ${cfg.minSample} are needed.`);
      const share = (d.unclassified / d.associated) * 100;
      return judge(share, `${d.unclassified} of ${d.associated} associated defects (${r2(share)}%) are unclassified`, { associatedDefects: d.associated, unclassified: d.unclassified }, [], d.truncated ? { incomplete: "the defect set is truncated, so full classification cannot be asserted." } : {});
    }
    case "quality_missing_release_evidence": {
      const e = rel.evidence;
      if (e.reportLinked === null) return unknown("the linked report is outside your visibility, so the evidence cannot be assessed as a whole.");
      if (!e.coverageReady) return unknown("requirement coverage rows have not been materialised for this release.");
      if (!rel.defects.available) return unknown("no issue type is mapped as a defect, so associated defects cannot be counted.");
      const missing = (e.reportLinked ? 0 : 1) + (e.evidenceRefs > 0 ? 0 : 1) + (e.associatedDefects > 0 ? 0 : 1);
      const facts = { linkedReport: e.reportLinked ? "yes" : "no", testEvidenceRefs: e.evidenceRefs, associatedDefects: e.associatedDefects };
      const text = `${missing} of 3 evidence kinds are absent (linked report: ${e.reportLinked ? "present" : "absent"}; test evidence: ${e.evidenceRefs}; associated defects: ${e.associatedDefects})`;
      const breached = missing >= cfg.threshold && missing > 0;
      const partial = !breached && missing > 0;
      return {
        ...base, value: missing, status: breached ? "breached" : partial ? "approaching" : "ok", severity: breached ? cfg.severity : partial ? "informational" : "unknown",
        explanation: breached ? `${text}, which reaches the limit of ${cfg.threshold}.` : partial ? `${text}: partly present, a prompt to look rather than a breach.` : `${text}.`,
        evidence: { issueKeys: [], facts: { ...common, ...facts } },
      };
    }
  }
}

/** Does this finding need a live record (breached), may a record be closed (ok), or left alone (unknown/approaching)? Same rule as Phase 4. */
export const recordAction = (f: Pick<QualityFinding, "status">): "raise" | "clear" | "keep" => (f.status === "breached" ? "raise" : f.status === "ok" ? "clear" : "keep");

export type RulesSummary = { enabledRules: number; breached: number; approaching: number; ok: number; unknown: number };
export function summarizeFindings(config: QualityRulesConfig, findings: Pick<QualityFinding, "status">[]): RulesSummary {
  const n = (s: QualityFinding["status"]) => findings.filter((f) => f.status === s).length;
  return { enabledRules: Object.values(config.rules).filter((r) => r.enabled).length, breached: n("breached"), approaching: n("approaching"), ok: n("ok"), unknown: n("unknown") };
}
