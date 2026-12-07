import { describe, expect, it } from "vitest";
import {
  APPROACHING, bottleneckDistribution, dedupeKeyFor, defaultDeliveryConfig, DELIVERY_RULE_IDS, DELIVERY_RULES, evaluateDeliveryRules, lookbackDays, parseDeliveryConfig, recordAction,
  type DeliveryRuleId, type DeliveryRuleInputs, type RepoInputs, type RunFact,
} from "./engine";

const ASOF = new Date("2026-11-01T12:00:00.000Z");
const H = 3_600_000, D = 86_400_000;
const ago = (hours: number) => new Date(ASOF.getTime() - hours * H);
const OK = { ok: true } as const;
const NO = { ok: false, reason: "No data was fetched, so this is Unknown." } as const;
const cov = (hoursAgo: number | null) => ({ status: "complete" as const, lastSuccessAt: hoursAgo === null ? null : ago(hoursAgo) });

function repo(over: Partial<RepoInputs> = {}): RepoInputs {
  return {
    repositoryId: 1, repository: "acme/web",
    coverage: { pull_requests: cov(1), commits: cov(1), pipelines: cov(1), deployments: cov(1), incidents: cov(1) },
    pullRequests: { avail: OK, items: [] }, pipelines: { avail: OK, defaultBranch: "main", runs: [] },
    merges: { avail: OK, productionConfigured: true, items: [] }, deployments: { avail: OK, productionConfigured: true, items: [] }, incidents: { avail: OK, items: [] },
    ...over,
  };
}
const only = (id: DeliveryRuleId, patch: Record<string, unknown> = {}) => {
  const c = defaultDeliveryConfig();
  c.rules[id] = { ...c.rules[id], enabled: true, ...patch };
  return c;
};
const run = (id: DeliveryRuleId, r: RepoInputs, patch: Record<string, unknown> = {}) => evaluateDeliveryRules({ repos: [r] }, only(id, patch), ASOF)[0];

const prs = (n: number, waitHours: number, extra: Record<string, unknown> = {}) =>
  Array.from({ length: n }, (_, i) => ({ number: i + 1, state: "merged" as const, isDraft: false, createdAt: ago(100 + i), mergedAt: ago(10), firstReviewAt: new Date(ago(100 + i).getTime() + waitHours * H), issueKeys: [], ...extra }));

describe("registry and configuration", () => {
  it("has every rule, all OFF by default, each with a formula, requirement and advisory recommendation", () => {
    expect(DELIVERY_RULE_IDS).toHaveLength(9);
    for (const id of DELIVERY_RULE_IDS) {
      const d = DELIVERY_RULES[id];
      expect(d.defaults.enabled).toBe(false);
      expect(d.formula.length).toBeGreaterThan(40);
      expect(d.requires.length).toBeGreaterThan(10);
      expect(d.recommendation).toMatch(/^Prompt to investigate/);
      expect(`${d.description} ${d.interpretation} ${d.recommendation}`).not.toMatch(/\bbecause\b|root cause|caused by/i);
    }
    expect(Object.values(defaultDeliveryConfig().rules).every((r) => !r.enabled)).toBe(true);
    expect(evaluateDeliveryRules({ repos: [repo()] }, defaultDeliveryConfig(), ASOF)).toEqual([]);
  });
  it("parses and validates strictly", () => {
    expect(parseDeliveryConfig(undefined)).toMatchObject({ ok: true });
    expect(parseDeliveryConfig({ rules: { nope: {} } })).toMatchObject({ ok: false, message: "Unknown rule nope." });
    expect(parseDeliveryConfig([])).toMatchObject({ ok: false });
    expect(parseDeliveryConfig({ rules: { delivery_long_review_wait: { threshold: -1 } } })).toMatchObject({ ok: false });
    expect(parseDeliveryConfig({ rules: { delivery_long_review_wait: { threshold: 100001 } } })).toMatchObject({ ok: false });
    expect(parseDeliveryConfig({ rules: { delivery_long_review_wait: { threshold: Number.NaN } } })).toMatchObject({ ok: false });
    expect(parseDeliveryConfig({ rules: { delivery_long_review_wait: { minSample: 0 } } })).toMatchObject({ ok: false });
    expect(parseDeliveryConfig({ rules: { delivery_long_review_wait: { minSample: 1.5 } } })).toMatchObject({ ok: false });
    expect(parseDeliveryConfig({ rules: { delivery_long_review_wait: { windowDays: 181 } } })).toMatchObject({ ok: false });
    expect(parseDeliveryConfig({ rules: { delivery_long_review_wait: { severity: "fatal" } } })).toMatchObject({ ok: false });
    expect(parseDeliveryConfig({ rules: { delivery_long_review_wait: { enabled: "yes" } } })).toMatchObject({ ok: false });
    expect(parseDeliveryConfig({ rules: { delivery_long_review_wait: { ageDays: 3 } } })).toMatchObject({ ok: false, message: expect.stringMatching(/no age/) });
    expect(parseDeliveryConfig({ rules: { delivery_stale_source_data: { windowDays: 3 } } })).toMatchObject({ ok: false });
    expect(parseDeliveryConfig({ rules: { delivery_repeated_pipeline_failures: { consecutiveFailures: 1 } } })).toMatchObject({ ok: false });
    expect(parseDeliveryConfig({ rules: { delivery_long_review_wait: { bogus: 1 } } })).toMatchObject({ ok: false });
    const p = parseDeliveryConfig({ rules: { delivery_aging_unmerged_prs: { enabled: true, threshold: 2, ageDays: 20, severity: "critical" } } });
    expect(p.ok && p.config.rules.delivery_aging_unmerged_prs).toMatchObject({ enabled: true, threshold: 2, ageDays: 20, severity: "critical", minSample: 1 });
  });
  it("look-back covers two windows only for enabled rules", () => {
    expect(lookbackDays(defaultDeliveryConfig())).toBe(0);
    expect(lookbackDays(only("delivery_throughput_decline", { windowDays: 10 }))).toBe(20);
  });
});

describe("long review wait (median hours, limit 24, minSample 5)", () => {
  const at = (w: number) => run("delivery_long_review_wait", repo({ pullRequests: { avail: OK, items: prs(5, w) } }));
  it("is ok below, breached at and above the limit", () => {
    expect(at(10)).toMatchObject({ status: "ok", value: 10 });
    expect(at(24)).toMatchObject({ status: "breached", value: 24, severity: "warning" });
    expect(at(30)).toMatchObject({ status: "breached", value: 30 });
  });
  it("is approaching from 80% of the limit", () => {
    expect(APPROACHING).toBe(0.8);
    expect(at(19.2)).toMatchObject({ status: "approaching", severity: "informational" });
    expect(at(19.1)).toMatchObject({ status: "ok" });
  });
  it("is unknown with too few reviewed PRs and lists awaiting PRs as evidence when judged", () => {
    expect(run("delivery_long_review_wait", repo({ pullRequests: { avail: OK, items: prs(4, 50) } }))).toMatchObject({ status: "unknown", value: null, severity: "unknown" });
    const waiting = { number: 99, state: "open" as const, isDraft: false, createdAt: ago(30), mergedAt: null, firstReviewAt: null, issueKeys: ["ABC-1"] };
    const f = run("delivery_long_review_wait", repo({ pullRequests: { avail: OK, items: [...prs(5, 30), waiting] } }));
    expect(f.evidence.facts).toMatchObject({ openAwaitingReview: 1, awaitingPrs: "#99", oldestAwaitingHours: 30 });
    expect(f.evidence.issueKeys).toEqual(["ABC-1"]);
  });
  it("missing coverage is unknown, never ok", () => {
    expect(run("delivery_long_review_wait", repo({ pullRequests: { avail: NO, items: [] } }))).toMatchObject({ status: "unknown", explanation: expect.stringContaining("Unknown") });
  });
  it("ignores PRs opened outside the window", () => {
    const old = prs(5, 100).map((p) => ({ ...p, createdAt: ago(31 * 24), firstReviewAt: ago(31 * 24 - 100) }));
    expect(run("delivery_long_review_wait", repo({ pullRequests: { avail: OK, items: old } })).status).toBe("unknown");
  });
});

describe("aging unmerged PRs (count of open non-draft older than ageDays 14, limit 3)", () => {
  const open = (n: number, ageDays: number, draft: boolean | null = false) => Array.from({ length: n }, (_, i) => ({ number: i + 1, state: "open" as const, isDraft: draft, createdAt: new Date(ASOF.getTime() - ageDays * D), mergedAt: null, firstReviewAt: null, issueKeys: [] }));
  const go = (items: ReturnType<typeof open>) => run("delivery_aging_unmerged_prs", repo({ pullRequests: { avail: OK, items } }));
  it("below, at and above the limit", () => {
    expect(go(open(2, 20))).toMatchObject({ status: "ok", value: 2 });
    expect(run("delivery_aging_unmerged_prs", repo({ pullRequests: { avail: OK, items: open(4, 20) } }), { threshold: 5 })).toMatchObject({ status: "approaching", value: 4 });
    expect(go(open(3, 20))).toMatchObject({ status: "breached", value: 3 });
    expect(go(open(4, 20))).toMatchObject({ status: "breached", value: 4 });
  });
  it("age boundary is inclusive; younger PRs, drafts and unknown draft state are not counted", () => {
    expect(go(open(3, 14)).status).toBe("breached");
    expect(go(open(3, 13.9)).status).toBe("ok");
    expect(go(open(3, 20, true)).value).toBe(0);
    const f = go(open(3, 20, null));
    expect(f.value).toBe(0);
    expect(f.evidence.facts.draftStateUnknown).toBe(3);
  });
  it("no open PRs with fetched data is a real zero; without fetched data it is unknown", () => {
    expect(go([])).toMatchObject({ status: "ok", value: 0 });
    expect(run("delivery_aging_unmerged_prs", repo({ pullRequests: { avail: NO, items: [] } })).status).toBe("unknown");
  });
});

describe("repeated pipeline failures", () => {
  const mk = (conclusions: string[], over: Partial<RunFact> = {}): RunFact[] => conclusions.map((c, i) => ({ workflow: "ci", branch: "feature", status: "completed", conclusion: c, startedAt: ago(i * 2 + 1.5), completedAt: ago(i * 2 + 1), ...over }));
  const go = (runs: RunFact[], patch: Record<string, unknown> = {}, defaultBranch: string | null = "main") => run("delivery_repeated_pipeline_failures", repo({ pipelines: { avail: OK, defaultBranch, runs } }), { minSample: 10, ...patch });
  it("failure rate below, at and above 30%", () => {
    expect(go(mk([..."fffffffssssssssssssssssssssss".slice(0, 0), ...Array(2).fill("failure"), ...Array(8).fill("success")]))).toMatchObject({ status: "ok", value: 20 });
    expect(go(mk([...Array(3).fill("failure"), ...Array(7).fill("success")]))).toMatchObject({ status: "breached", value: 30 });
    expect(go(mk([...Array(4).fill("failure"), ...Array(6).fill("success")]))).toMatchObject({ status: "breached", value: 40 });
    expect(go(mk([...Array(5).fill("failure"), ...Array(15).fill("success")]))).toMatchObject({ status: "approaching", value: 25 });
  });
  it("counts timed_out as failure; cancelled and skipped are not completed attempts", () => {
    expect(go(mk([...Array(3).fill("timed_out"), ...Array(7).fill("success"), "cancelled", "skipped"]))).toMatchObject({ status: "breached", value: 30, evidence: { facts: { attempts: 10 } } });
  });
  it("is unknown below minSample and without pipeline data", () => {
    expect(go(mk(Array(9).fill("failure")))).toMatchObject({ status: "unknown" });
    expect(run("delivery_repeated_pipeline_failures", repo({ pipelines: { avail: NO, defaultBranch: "main", runs: [] } }))).toMatchObject({ status: "unknown" });
  });
  it("consecutive failures of one workflow on the default branch breach regardless of rate or sample", () => {
    const runs = [...mk(Array(5).fill("failure"), { branch: "main" }), ...mk(Array(20).fill("success"), { branch: "feature" })];
    expect(go(runs, { consecutiveFailures: 5 })).toMatchObject({ status: "breached", evidence: { facts: { consecutiveFailuresOnDefaultBranch: 5, consecutiveWorkflow: "ci" } } });
    expect(go(mk(Array(5).fill("failure"), { branch: "main" }), { consecutiveFailures: 5 })).toMatchObject({ status: "breached", value: null });
    expect(go(mk(Array(4).fill("failure"), { branch: "main" }), { consecutiveFailures: 5, minSample: 1 }).status).toBe("breached"); // rate 100% >= 30
    expect(go(mk(Array(4).fill("failure"), { branch: "main" }), { consecutiveFailures: 5 })).toMatchObject({ status: "unknown" });
  });
  it("a success in between resets the streak; without a default branch no streak is claimed", () => {
    const runs = mk(["failure", "failure", "success", "failure", "failure", "failure", ...Array(10).fill("success")], { branch: "main" });
    expect(go(runs, { consecutiveFailures: 3, threshold: 90 }).status).toBe("ok");
    expect(go(mk(Array(6).fill("failure"), { branch: "main" }), { consecutiveFailures: 3, minSample: 1, threshold: 101 }, null).evidence.facts.consecutiveFailuresOnDefaultBranch).toBeNull();
  });
});

describe("pipeline duration increase", () => {
  const runs = (n: number, minutes: number, fromHours: number): RunFact[] => Array.from({ length: n }, (_, i) => ({ workflow: "ci", branch: "main", status: "completed", conclusion: "success", startedAt: ago(fromHours + i), completedAt: new Date(ago(fromHours + i).getTime() + minutes * 60_000) }));
  const go = (cur: number, prev: number, n = 10, pn = 10) => run("delivery_pipeline_duration_increase", repo({ pipelines: { avail: OK, defaultBranch: "main", runs: [...runs(n, cur, 24), ...runs(pn, prev, 24 * 14 + 24)] } }));
  it("below, at, above 25% and approaching", () => {
    expect(go(11, 10)).toMatchObject({ status: "ok", value: 10 });
    expect(go(12.5, 10)).toMatchObject({ status: "breached", value: 25 });
    expect(go(15, 10)).toMatchObject({ status: "breached", value: 50 });
    expect(go(12, 10)).toMatchObject({ status: "approaching", value: 20 });
    expect(go(8, 10)).toMatchObject({ status: "ok", value: -20 });
  });
  it("needs minSample in BOTH windows", () => {
    expect(go(20, 10, 9, 10).status).toBe("unknown");
    expect(go(20, 10, 10, 9).status).toBe("unknown");
  });
  it("runs without a start time have no duration", () => {
    const r = runs(10, 10, 24).map((x) => ({ ...x, startedAt: null }));
    expect(run("delivery_pipeline_duration_increase", repo({ pipelines: { avail: OK, defaultBranch: null, runs: [...r, ...runs(10, 5, 24 * 14 + 24)] } })).status).toBe("unknown");
  });
});

describe("deployment delay (median merge to production, limit 72 h, changes WITH evidence only)", () => {
  const ch = (hours: (number | null)[]) => hours.map((h, i) => ({ number: i + 1, mergedAt: ago(48 + i), deployDelayHours: h, excludedCode: h === null ? "no_production_deployment" : null }));
  const go = (hours: (number | null)[], over: Partial<RepoInputs> = {}) => run("delivery_deployment_delay", repo({ merges: { avail: OK, productionConfigured: true, items: ch(hours) }, ...over }));
  it("below, at, above and approaching", () => {
    expect(go([10, 20, 30, 40, 50])).toMatchObject({ status: "ok", value: 30 });
    expect(go([72, 72, 72, 72, 72])).toMatchObject({ status: "breached", value: 72 });
    expect(go([100, 100, 100, 100, 100])).toMatchObject({ status: "breached" });
    expect(go([60, 60, 60, 60, 60])).toMatchObject({ status: "approaching" });
  });
  it("excludes and counts changes without association (never zero)", () => {
    const f = go([100, 100, 100, 100, 100, null, null, null]);
    expect(f.value).toBe(100);
    expect(f.evidence.facts).toMatchObject({ changesWithEvidence: 5, excludedWithoutAssociation: 3, mergedInWindow: 8 });
    expect(go([100, 100, 100, 100, null, null]).status).toBe("unknown");
  });
  it("is unknown without a production environment or deployment data", () => {
    expect(go([100, 100, 100, 100, 100], { merges: { avail: OK, productionConfigured: false, items: ch([100, 100, 100, 100, 100]) } }).status).toBe("unknown");
    expect(go([100, 100, 100, 100, 100], { merges: { avail: NO, productionConfigured: true, items: [] } }).status).toBe("unknown");
  });
});

describe("high change failure rate", () => {
  const dep = (terminals: (string | null)[], incident = false) => terminals.map((t, i) => ({ id: i + 1, at: ago(24 + i), terminal: t as "success" | "failure" | "error" | null, qualifyingIncident: incident }));
  const go = (items: ReturnType<typeof dep>, over: Partial<RepoInputs> = {}, patch: Record<string, unknown> = {}) => run("delivery_high_change_failure_rate", repo({ deployments: { avail: OK, productionConfigured: true, items }, ...over }), patch);
  it("below, at and above 15%", () => {
    expect(go(dep([...Array(1).fill("failure"), ...Array(9).fill("success")]), {}, { threshold: 12.5 })).toMatchObject({ status: "approaching", value: 10 });
    expect(go(dep([...Array(1).fill("failure"), ...Array(19).fill("success")]))).toMatchObject({ status: "ok", value: 5 });
    expect(go(dep([...Array(3).fill("failure"), ...Array(17).fill("success")]))).toMatchObject({ status: "breached", value: 15 });
    expect(go(dep([...Array(4).fill("error"), ...Array(6).fill("success")]))).toMatchObject({ status: "breached", value: 40 });
  });
  it("a qualifying incident link makes a successful deployment a failure", () => {
    const items = [...dep(Array(5).fill("success")).map((d, i) => ({ ...d, qualifyingIncident: i < 2 })), ...dep(Array(5).fill("success")).map((d) => ({ ...d, id: d.id + 10 }))];
    expect(go(items)).toMatchObject({ status: "breached", value: 20, evidence: { facts: { withQualifyingIncident: 2 } } });
  });
  it("deployments without a terminal status are excluded and counted", () => {
    const f = go(dep([...Array(5).fill("success"), null, null]));
    expect(f.evidence.facts.excludedWithoutTerminalStatus).toBe(2);
    expect(go(dep(["success", "success", null, null, null, null, null])).status).toBe("unknown");
  });
  it("is Unknown when incident coverage is missing, with the incident-source message", () => {
    const f = go(dep(Array(10).fill("failure")), { incidents: { avail: { ok: false, reason: "No incident source is connected, so this is Unknown." }, items: [] } });
    expect(f).toMatchObject({ status: "unknown", value: null });
    expect(f.explanation).toMatch(/No incident source is connected: change failure rate is Unknown/);
  });
  it("is unknown without production environments or deployments", () => {
    expect(go([], { deployments: { avail: OK, productionConfigured: false, items: [] } }).status).toBe("unknown");
    expect(go([]).status).toBe("unknown");
  });
});

describe("long recovery (median hours, limit 24; or unresolved beyond ageDays 3)", () => {
  const inc = (hours: (number | null)[], openedHoursAgo = 100) => hours.map((h, i) => ({ ref: `pd/${i}`, openedAt: ago(openedHoursAgo + i), resolvedAt: h === null ? null : new Date(ago(openedHoursAgo + i).getTime() + h * H) }));
  const go = (items: ReturnType<typeof inc>, patch: Record<string, unknown> = {}) => run("delivery_long_recovery", repo({ incidents: { avail: OK, items } }), patch);
  it("below, at, above and approaching", () => {
    expect(go(inc([2, 4, 6]))).toMatchObject({ status: "ok", value: 4 });
    expect(go(inc([24, 24, 24]))).toMatchObject({ status: "breached", value: 24 });
    expect(go(inc([30, 40, 50]))).toMatchObject({ status: "breached", value: 40 });
    expect(go(inc([20, 20, 20]))).toMatchObject({ status: "approaching" });
  });
  it("insufficient completed recoveries are unknown; short-lived unresolved incidents never make it ok", () => {
    expect(go(inc([2, 4]))).toMatchObject({ status: "unknown" });
    expect(go(inc([2, 4, null], 10)).status).toBe("unknown");
  });
  it("an unresolved incident older than ageDays breaches even with no completed recovery (censored, never zero)", () => {
    const f = go(inc([null], 24 * 4));
    expect(f).toMatchObject({ status: "breached", value: 96 });
    expect(f.evidence.facts).toMatchObject({ completedRecoveries: 0, unresolvedOlderThanAge: 1 });
    expect(f.explanation).toMatch(/censored/);
    expect(go(inc([null], 24 * 3)).status).toBe("breached"); // boundary inclusive
    expect(go(inc([null], 24 * 3 - 1)).status).toBe("unknown");
  });
  it("is unknown without incident coverage", () => {
    expect(run("delivery_long_recovery", repo({ incidents: { avail: NO, items: [] } })).status).toBe("unknown");
  });
});

describe("throughput decline", () => {
  const merged = (cur: number, prev: number) => [
    ...Array.from({ length: cur }, (_, i) => ({ number: i + 1, state: "merged" as const, isDraft: false, createdAt: ago(24 * 20), mergedAt: ago(24 + i), firstReviewAt: null, issueKeys: [] })),
    ...Array.from({ length: prev }, (_, i) => ({ number: 100 + i, state: "merged" as const, isDraft: false, createdAt: ago(24 * 40), mergedAt: ago(24 * 15 + i), firstReviewAt: null, issueKeys: [] })),
  ];
  const go = (cur: number, prev: number) => run("delivery_throughput_decline", repo({ pullRequests: { avail: OK, items: merged(cur, prev) } }));
  it("below, at, above 30%", () => {
    expect(go(10, 10)).toMatchObject({ status: "ok", value: 0 });
    expect(go(7, 10)).toMatchObject({ status: "breached", value: 30 });
    expect(go(5, 10)).toMatchObject({ status: "breached", value: 50 });
    expect(run("delivery_throughput_decline", repo({ pullRequests: { avail: OK, items: merged(8, 10) } }), { threshold: 25 })).toMatchObject({ status: "approaching", value: 20 });
    expect(go(8, 10)).toMatchObject({ status: "ok", value: 20 });
    expect(go(15, 10)).toMatchObject({ status: "ok", value: -50 });
  });
  it("needs minSample merged PRs in both windows", () => {
    expect(go(4, 10).status).toBe("unknown");
    expect(go(10, 4).status).toBe("unknown");
  });
});

describe("stale source data", () => {
  const go = (coverage: RepoInputs["coverage"], patch: Record<string, unknown> = {}) => run("delivery_stale_source_data", repo({ coverage }), patch);
  const all = (h: number | null) => ({ pull_requests: cov(h), commits: cov(h), pipelines: cov(h), deployments: cov(h), incidents: cov(h) });
  it("below, at and above 48 hours", () => {
    expect(go(all(10))).toMatchObject({ status: "ok", value: 10 });
    expect(go(all(40))).toMatchObject({ status: "approaching", value: 40 });
    expect(go(all(48))).toMatchObject({ status: "approaching", value: 48 });
    expect(go(all(48.5))).toMatchObject({ status: "breached", value: 48.5 });
    expect(go(all(100))).toMatchObject({ status: "breached", value: 100 });
  });
  it("missing, never fetched or failed coverage is breached, never healthy", () => {
    const missing = go({ ...all(1), incidents: null });
    expect(missing).toMatchObject({ status: "breached", value: 1 });
    expect(missing.explanation).toMatch(/incidents \(never fetched\)/);
    expect(go({ ...all(1), pipelines: { status: "failed", lastSuccessAt: ago(1) } }).evidence.facts.datasetsAtFault).toBe("pipelines");
    const none = go({ pull_requests: null, commits: null, pipelines: null, deployments: null, incidents: null });
    expect(none).toMatchObject({ status: "breached", value: null });
    expect(go({ ...all(1), deployments: { status: "complete", lastSuccessAt: null } }).status).toBe("breached");
  });
});

describe("determinism, keys and lifecycle semantics", () => {
  const inputs: DeliveryRuleInputs = { repos: [repo({ repositoryId: 2, repository: "acme/zeta" }), repo({ repository: "acme/web", pullRequests: { avail: OK, items: prs(5, 40) } })] };
  const cfg = (() => { const c = defaultDeliveryConfig(); for (const id of DELIVERY_RULE_IDS) c.rules[id].enabled = true; return c; })();
  it("same inputs and a pinned asOf give identical findings, ordered by repository then rule", () => {
    const a = evaluateDeliveryRules(inputs, cfg, ASOF), b = evaluateDeliveryRules({ repos: [...inputs.repos].reverse() }, cfg, ASOF);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a).toHaveLength(18);
    expect(a[0].scope.name).toBe("acme/web");
    expect(a.map((f) => f.ruleId).slice(0, 9)).toEqual([...DELIVERY_RULE_IDS]);
  });
  it("dedupeKey is stable: rule + repository only, independent of values and time", () => {
    const f1 = evaluateDeliveryRules(inputs, cfg, ASOF).find((f) => f.ruleId === "delivery_long_review_wait" && f.scope.name === "acme/web");
    const f2 = evaluateDeliveryRules({ repos: [repo({ pullRequests: { avail: OK, items: prs(5, 99) } })] }, cfg, new Date(ASOF.getTime() + 3 * D)).find((f) => f.ruleId === "delivery_long_review_wait");
    expect(f1?.dedupeKey).toBe("delivery_long_review_wait|repository|acme/web");
    expect(f2?.dedupeKey).toBe(f1?.dedupeKey);
    expect(dedupeKeyFor("delivery_long_review_wait", "x".repeat(150))).toHaveLength("delivery_long_review_wait|repository|".length + 100);
  });
  it("only breached findings raise, ok clears and unknown/approaching leave records alone", () => {
    expect(recordAction({ status: "breached" })).toBe("raise");
    expect(recordAction({ status: "ok" })).toBe("clear");
    expect(recordAction({ status: "unknown" })).toBe("keep");
    expect(recordAction({ status: "approaching" })).toBe("keep");
  });
  it("every finding carries the Phase 4 fields", () => {
    for (const f of evaluateDeliveryRules(inputs, cfg, ASOF)) {
      expect(Object.keys(f).sort()).toEqual(["dataFreshness", "dedupeKey", "evaluationPeriod", "evidence", "explanation", "recommendation", "ruleId", "scope", "severity", "status", "threshold", "title", "unit", "value"]);
      expect(f.scope.type).toBe("repository");
      if (f.status === "unknown") { expect(f.value).toBeNull(); expect(f.severity).toBe("unknown"); }
    }
  });
  it("bottleneck distribution counts breached and approaching by rule and repository only", () => {
    const d = bottleneckDistribution([{ ruleId: "b", repository: "r1", status: "breached" }, { ruleId: "b", repository: "r1", status: "breached" }, { ruleId: "a", repository: "r2", status: "approaching" }, { ruleId: "a", repository: "r3", status: "unknown" }, { ruleId: "a", repository: "r3", status: "ok" }]);
    expect(d).toEqual([{ ruleId: "a", repository: "r2", breached: 0, approaching: 1 }, { ruleId: "b", repository: "r1", breached: 2, approaching: 0 }]);
  });
});
