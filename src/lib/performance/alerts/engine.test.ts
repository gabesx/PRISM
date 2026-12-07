import { describe, expect, it } from "vitest";
import {
  RULES,
  RULE_IDS,
  comparisonWindows,
  dedupe,
  defaultConfig,
  evaluateChange,
  evaluateLevel,
  parseConfig,
  readConfig,
  summarizeAlerts,
  withLifecycle,
  type ChangeInput,
  type LevelInput,
  type Period,
} from "./engine";

const now = new Date("2026-11-05T12:00:00Z");
const P = (start: string, end: string): Period => ({ start, end });
const cur = P("2026-06-06", "2026-07-05");
const prev = P("2026-05-07", "2026-06-05");
const scope = { type: "organization" as const, id: "all", label: "Organisation" };
const rule = (id: keyof typeof RULES, over: Partial<ChangeInput["cfg"]> = {}) => ({ ...RULES[id].defaults, ...over });

const change = (over: Partial<ChangeInput> & { cur?: number | null; prev?: number | null; curN?: number; prevN?: number } = {}): ChangeInput => ({
  def: RULES.team_completion_decline,
  cfg: rule("team_completion_decline"),
  scope,
  now,
  freshness: "healthy",
  link: "/performance",
  current: { value: over.cur === undefined ? 0.6 : over.cur, sample: over.curN ?? 50, period: cur },
  previous: { value: over.prev === undefined ? 0.75 : over.prev, sample: over.prevN ?? 50, period: prev },
  ...over,
});

describe("evaluateChange: threshold boundaries and units", () => {
  it("breaches at exactly the threshold, not just beyond it", () => {
    expect(evaluateChange(change({ cur: 0.65, prev: 0.75 })).status).toBe("breached"); // -10.0 pp
    expect(evaluateChange(change({ cur: 0.651, prev: 0.75 })).status).toBe("ok"); // -9.9 pp
  });
  it("is not thrown by floating-point noise at the boundary", () => {
    expect(evaluateChange(change({ cur: 0.7, prev: 0.8 })).status).toBe("breached"); // 0.7 - 0.8 = -0.10000000000000009
    expect(evaluateChange(change({ cur: 0.3 + 0.4, prev: 0.8 })).absoluteChange).toBe(-10);
  });
  it("reports percentage points, never a percentage of the old value", () => {
    const e = evaluateChange(change({ cur: 0.4, prev: 0.5 })); // -10 pp, but -20% relative
    expect(e.absoluteChange).toBe(-10);
    expect(e.relativeChange).toBe(-0.2);
    expect(e.status).toBe("breached");
  });
  it("a fall below the threshold in points is ok even when large in relative terms", () => {
    const e = evaluateChange(change({ cur: 0.04, prev: 0.1 })); // -6 pp, -60% relative
    expect(e.status).toBe("ok");
    expect(e.relativeChange).toBe(-0.6);
  });
  it("a decrease rule ignores rises and an increase rule ignores falls", () => {
    expect(evaluateChange(change({ cur: 0.95, prev: 0.5 })).status).toBe("ok");
    const carry = (cur: number, prev: number) => evaluateChange({ ...change({ cur, prev }), def: RULES.carry_over_increase, cfg: rule("carry_over_increase") });
    expect(carry(0.3, 0.15).status).toBe("breached"); // +15 pp
    expect(carry(0.1, 0.3).status).toBe("ok");
  });
  it("uses the configured threshold", () => {
    expect(evaluateChange(change({ cur: 0.7, prev: 0.75, cfg: rule("team_completion_decline", { threshold: 5 }) })).status).toBe("breached");
  });
  it("gives no relative change when the earlier value is zero, and does not divide by it", () => {
    const e = evaluateChange({ ...change({ cur: 0.4, prev: 0 }), def: RULES.carry_over_increase, cfg: rule("carry_over_increase") });
    expect(e.relativeChange).toBeNull();
    expect(e.absoluteChange).toBe(40);
    expect(e.status).toBe("breached");
  });
  it("explains itself in words, with both values and both periods filled in", () => {
    const e = evaluateChange(change({ cur: 0.6, prev: 0.75 }));
    expect(e.explanation).toMatch(/fell 15 percentage points, from 75% to 60%/);
    expect(e.currentPeriod).toEqual(cur);
    expect(e.previousPeriod).toEqual(prev);
    expect(e.threshold).toBe(10);
    expect(e.evaluatedAt).toBe(now.toISOString());
  });
});

describe("evaluateChange: insufficient data is never a warning", () => {
  it("missing historical period", () => {
    const e = evaluateChange(change({ prev: null }));
    expect(e).toMatchObject({ status: "insufficient_data", lifecycle: "unknown" });
    expect(e.reason).toMatch(/no figure/);
  });
  it("too few observations on either side", () => {
    expect(evaluateChange(change({ curN: 9 })).status).toBe("insufficient_data");
    expect(evaluateChange(change({ prevN: 9 })).status).toBe("insufficient_data");
    expect(evaluateChange(change({ curN: 10, prevN: 10 })).status).toBe("breached");
  });
  it("a sample requirement raised by configuration", () => {
    expect(evaluateChange(change({ cfg: rule("team_completion_decline", { minSample: 100 }) })).status).toBe("insufficient_data");
  });
  it("stale, failed and unknown source data", () => {
    for (const freshness of ["stale", "failed", "unknown"] as const) {
      const e = evaluateChange(change({ freshness }));
      expect(e.status, freshness).toBe("insufficient_data");
      expect(e.dataFreshness).toBe(freshness);
    }
  });
  it("non-finite values", () => {
    expect(evaluateChange(change({ cur: Number.NaN })).status).toBe("insufficient_data");
  });
});

describe("evaluateLevel", () => {
  const level = (over: Partial<LevelInput> & { value?: number | null } = {}): LevelInput => ({
    def: RULES.sync_failures,
    cfg: rule("sync_failures"),
    scope: { type: "source", id: "jira", label: "Jira" },
    now,
    freshness: "healthy",
    link: "/settings/data-health",
    value: 3,
    describe: (v) => `${v} sync attempts in a row failed`,
    ...over,
  });
  it("breaches at the limit and below it does not", () => {
    expect(evaluateLevel(level({ value: 3 })).status).toBe("breached");
    expect(evaluateLevel(level({ value: 2 })).status).toBe("ok");
    expect(evaluateLevel(level({ value: 3 })).severity).toBe("critical");
  });
  it("source freshness at exactly twice the interval", () => {
    const base = { def: RULES.source_freshness, cfg: rule("source_freshness") };
    expect(evaluateLevel(level({ ...base, value: 2 })).status).toBe("breached");
    expect(evaluateLevel(level({ ...base, value: 1.99 })).status).toBe("ok");
  });
  it("no figure is insufficient data", () => {
    expect(evaluateLevel(level({ value: null })).status).toBe("insufficient_data");
  });
  it("a sample rule needs enough observations", () => {
    const base = { def: RULES.workload_over_utilized_share, cfg: rule("workload_over_utilized_share", { enabled: true }) };
    expect(evaluateLevel(level({ ...base, value: 80, sample: 4 })).status).toBe("insufficient_data");
    expect(evaluateLevel(level({ ...base, value: 80, sample: 5 })).status).toBe("breached");
  });
});

describe("names", () => {
  it("every rule has a neutral KPI name that does not claim a change, and evaluations carry it", () => {
    for (const id of RULE_IDS) expect(RULES[id].name, id).not.toMatch(/\b(fell|rose)\b/);
    expect(evaluateChange(change({ cur: 0.74, prev: 0.75 })).kpiName).toBe("Team completion rate");
  });
});

describe("lifecycle, recovery and duplicates", () => {
  const breached = evaluateChange(change({ cur: 0.5, prev: 0.75 }));
  const fine = evaluateChange(change({ cur: 0.74, prev: 0.75 }));
  const unknown = evaluateChange(change({ prev: null }));
  it("active while breached, no longer breached once the next comparison is fine after a breached one, clear when it never was", () => {
    expect(withLifecycle(breached, null).lifecycle).toBe("active");
    expect(withLifecycle(breached, breached).lifecycle).toBe("active");
    expect(withLifecycle(fine, breached).lifecycle).toBe("no_longer_breached");
    expect(withLifecycle(fine, fine).lifecycle).toBe("clear");
    expect(withLifecycle(fine, null).lifecycle).toBe("clear");
  });
  it("never reads an unjudged evaluation as no longer breached or active", () => {
    expect(withLifecycle(unknown, breached).lifecycle).toBe("unknown");
    expect(withLifecycle(fine, unknown).lifecycle).toBe("clear");
  });
  it("one alert per rule, scope and period", () => {
    expect(dedupe([breached, { ...breached }, fine]).length).toBe(1); // fine has the same rule, scope and period
    const other = evaluateChange({ ...change({ cur: 0.5, prev: 0.75 }), scope: { type: "squad", id: "Red", label: "Red" } });
    expect(dedupe([breached, other, { ...other }]).length).toBe(2);
    expect(breached.dedupeKey).toBe("team_completion_decline|organization:all|2026-06-06..2026-07-05");
  });
  it("summarises active alerts by severity and counts what could not be judged", () => {
    const critical = evaluateLevel({
      def: RULES.sync_failures, cfg: rule("sync_failures"), scope: { type: "source", id: "jira", label: "Jira" }, now, freshness: "healthy", link: "/", value: 4, describe: (v) => `${v} failed`,
    });
    const s = summarizeAlerts([withLifecycle(breached, null), withLifecycle(critical, null), withLifecycle(fine, breached), withLifecycle(unknown, null)]);
    expect(s).toEqual({ active: 2, critical: 1, warning: 1, noLongerBreached: 1, notEvaluated: 1, highest: "critical" });
    expect(summarizeAlerts([]).highest).toBeNull();
  });
});

describe("comparison windows", () => {
  it("are equal in length, touch without overlapping, and end lagDays before today", () => {
    const [w0, w1, w2] = comparisonWindows("2026-11-05", 30, 90);
    expect(w0).toEqual({ start: "2026-07-09", end: "2026-08-07" });
    expect(w1).toEqual({ start: "2026-06-09", end: "2026-07-08" });
    expect(w2).toEqual({ start: "2026-05-10", end: "2026-06-08" });
    for (const [a, b] of [[w1, w0], [w2, w1]]) expect(Date.parse(b.start) - Date.parse(a.end)).toBe(86_400_000);
  });
  it("with no lag the newest window ends today", () => {
    expect(comparisonWindows("2026-11-05", 7, 0)[0]).toEqual({ start: "2026-10-30", end: "2026-11-05" });
  });
});

describe("configuration", () => {
  it("defaults: master switch off, individual alerts absent, unapproved rules off", () => {
    const c = defaultConfig();
    expect(c.enabled).toBe(false);
    expect(c.windowDays).toBe(30);
    expect(c.lagDays).toBe(90);
    expect(c.rules.team_completion_decline).toEqual({ enabled: true, threshold: 10, severity: "warning", minSample: 10 });
    expect(c.rules.sync_failures).toMatchObject({ threshold: 3, severity: "critical" });
    for (const id of ["workload_over_utilized_share", "unmapped_squad_issues", "unmatched_active_users"] as const) expect(c.rules[id].enabled).toBe(false);
    expect(Object.keys(c.rules).sort()).toEqual([...RULE_IDS].sort());
  });
  it("accepts a valid partial change and keeps the rest", () => {
    const r = parseConfig({ enabled: true, rules: { team_completion_decline: { threshold: 8 } } });
    expect(r.ok && r.config.enabled).toBe(true);
    expect(r.ok && r.config.rules.team_completion_decline).toEqual({ enabled: true, threshold: 8, severity: "warning", minSample: 10 });
    expect(r.ok && r.config.rules.sync_failures.threshold).toBe(3);
  });
  it("rejects unknown settings, wrong types and out-of-range values", () => {
    const bad = (v: unknown) => expect(parseConfig(v).ok).toBe(false);
    bad(null); bad([]); bad("x");
    bad({ surprise: 1 });
    bad({ enabled: "yes" });
    bad({ windowDays: 3 }); bad({ windowDays: 91 }); bad({ windowDays: 30.5 });
    bad({ lagDays: -1 }); bad({ lagDays: 400 });
    bad({ rules: [] });
    bad({ rules: { not_a_rule: {} } });
    bad({ rules: { team_completion_decline: { threshold: 0 } } });
    bad({ rules: { team_completion_decline: { threshold: 101 } } });
    bad({ rules: { team_completion_decline: { threshold: "10" } } });
    bad({ rules: { team_completion_decline: { severity: "info" } } });
    bad({ rules: { team_completion_decline: { minSample: 0 } } });
    bad({ rules: { sync_failures: { threshold: 2.5 } } });
    bad({ rules: { sync_failures: { bogus: 1 } } });
    bad({ rules: { source_freshness: { threshold: 0.5 } } });
  });
  it("a missing or corrupt stored value reads as the defaults, which are off", () => {
    expect(readConfig(undefined)).toEqual(defaultConfig());
    expect(readConfig({ enabled: "garbage" })).toEqual(defaultConfig());
    expect(readConfig({ enabled: true }).enabled).toBe(true);
  });
  it("every rule has a definition, a default inside its own limits, and unique ids", () => {
    for (const id of RULE_IDS) {
      expect(RULES[id].id).toBe(id);
      expect(parseConfig({ rules: { [id]: RULES[id].defaults } }).ok, id).toBe(true);
    }
  });
});
