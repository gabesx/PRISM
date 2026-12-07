import { describe, expect, it } from "vitest";
import {
  confluenceExpectedInterval,
  consecutiveFailures,
  evaluateSource,
  githubExpectedInterval,
  githubRecordsProcessed,
  graceMs,
  jiraExpectedInterval,
  jiraRecordsProcessed,
  longestWeekdayGapDays,
  overallState,
  severityFor,
  staleAfterMs,
  stateCounts,
  syncGaps,
  sanitizeError,
  truncateError,
  QUALITY_CHECKS,
  type SourceInput,
} from "./dataHealth";

const H = 3_600_000;
const D = 24 * H;
const now = new Date("2026-11-05T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

const base = (over: Partial<SourceInput> = {}): SourceInput => ({
  configured: true,
  interval: { ms: D, label: "daily" },
  lastSuccessAt: ago(5 * H),
  lastAttempt: { status: "success", startedAt: ago(5 * H), finishedAt: ago(5 * H - 60_000), error: null },
  tracksAttempts: true,
  ...over,
});

describe("expected intervals follow each source's own schedule", () => {
  it("Jira: daily, weekly by weekdays, monthly, custom, and off", () => {
    const j = (over: object) => jiraExpectedInterval({ enabled: true, frequency: "daily", weekdays: [], customDays: 1, ...over });
    expect(j({}).ms).toBe(D);
    expect(j({ frequency: "weekly", weekdays: [2, 3, 4, 5, 6] }).ms).toBe(3 * D); // Sat -> Tue
    expect(j({ frequency: "weekly", weekdays: [1] }).ms).toBe(7 * D);
    expect(j({ frequency: "monthly" }).ms).toBe(30 * D);
    expect(j({ frequency: "custom", customDays: 3 }).ms).toBe(3 * D);
    expect(j({ enabled: false })).toMatchObject({ ms: null });
    expect(j({ frequency: "weekly", weekdays: [] })).toMatchObject({ ms: null });
    expect(j({ frequency: "hourly" })).toMatchObject({ ms: null });
  });
  it("GitHub: weekly and monthly; off or unknown gives no expectation", () => {
    expect(githubExpectedInterval("weekly").ms).toBe(7 * D);
    expect(githubExpectedInterval("monthly").ms).toBe(30 * D);
    expect(githubExpectedInterval("off")).toMatchObject({ ms: null });
    expect(githubExpectedInterval(null)).toMatchObject({ ms: null });
    expect(githubExpectedInterval("daily")).toMatchObject({ ms: null });
  });
  it("Confluence: the fixed 20-hour cadence", () => {
    expect(confluenceExpectedInterval().ms).toBe(20 * H);
  });
  it("the weekday gap handles wrap-around and junk", () => {
    expect(longestWeekdayGapDays([1, 3, 5])).toBe(3);
    expect(longestWeekdayGapDays([7, 1])).toBe(6);
    expect(longestWeekdayGapDays([0, 9, 2])).toBe(7);
    expect(longestWeekdayGapDays([])).toBeNull();
  });
  it("the allowance scales with the interval and never drops below three hours", () => {
    expect(graceMs(20 * H)).toBe(3 * H);
    expect(graceMs(D)).toBe(Math.round(D * 0.15));
    expect(staleAfterMs(7 * D)).toBe(7 * D + Math.round(7 * D * 0.15));
  });
});

describe("evaluateSource", () => {
  it("is healthy only when the last success is inside the interval", () => {
    expect(evaluateSource(base(), now).state).toBe("healthy");
  });
  it("is stale once the last success is older than interval plus allowance, and not before", () => {
    expect(evaluateSource(base({ lastSuccessAt: ago(D + graceMs(D) - 1000) }), now).state).toBe("healthy");
    expect(evaluateSource(base({ lastSuccessAt: ago(D + graceMs(D) + 1000) }), now).state).toBe("stale");
  });
  it("judges a weekly source against a week, not a day", () => {
    const weekly = base({ interval: { ms: 7 * D, label: "weekly" }, lastSuccessAt: ago(3 * D) });
    expect(evaluateSource(weekly, now).state).toBe("healthy");
    expect(evaluateSource(base({ lastSuccessAt: ago(3 * D) }), now).state).toBe("stale");
  });
  it("is failed when the newest attempt failed after the last success, whatever the age", () => {
    const failed = base({ lastAttempt: { status: "failed", startedAt: ago(H), finishedAt: ago(H - 1000), error: "boom" } });
    expect(evaluateSource(failed, now).state).toBe("failed");
  });
  it("is not failed when a success followed the failure", () => {
    const recovered = base({ lastAttempt: { status: "failed", startedAt: ago(10 * H), finishedAt: null, error: "x" }, lastSuccessAt: ago(5 * H) });
    expect(evaluateSource(recovered, now).state).toBe("healthy");
  });
  it("is unknown, never healthy, when nothing has ever succeeded", () => {
    expect(evaluateSource(base({ lastSuccessAt: null, lastAttempt: null }), now).state).toBe("unknown");
  });
  it("is unknown when no interval can be established, even with a recent success", () => {
    const e = evaluateSource(base({ interval: { ms: null, reason: "off" } }), now);
    expect(e.state).toBe("unknown");
    expect(e.reason).toBe("off");
  });
  it("is unknown for an integration that is not configured", () => {
    expect(evaluateSource(base({ configured: false, notConfiguredReason: "No credentials." }), now)).toMatchObject({ state: "unknown", reason: "No credentials." });
  });
  it("without attempt history (Confluence) healthy still rests on the last success alone", () => {
    expect(evaluateSource(base({ tracksAttempts: false, lastAttempt: null }), now).state).toBe("healthy");
    expect(evaluateSource(base({ tracksAttempts: false, lastAttempt: null, lastSuccessAt: ago(30 * D) }), now).state).toBe("stale");
  });
  it("a run still in progress does not change the verdict", () => {
    const running = base({ lastAttempt: { status: "running", startedAt: ago(60_000), finishedAt: null, error: null } });
    expect(evaluateSource(running, now).state).toBe("healthy");
  });
});

describe("rollups", () => {
  it("the overall state is the worst among configured, scheduled sources", () => {
    const s = (state: "healthy" | "stale" | "failed" | "unknown", configured = true, scheduled = true) => ({ state, configured, scheduled });
    expect(overallState([s("healthy"), s("healthy")])).toBe("healthy");
    expect(overallState([s("healthy"), s("stale")])).toBe("stale");
    expect(overallState([s("stale"), s("failed")])).toBe("failed");
    expect(overallState([s("healthy"), s("unknown")])).toBe("unknown");
    expect(overallState([s("failed", false), s("healthy")])).toBe("healthy"); // an unconfigured source is ignored
    expect(overallState([s("healthy", true, false)])).toBe("unknown"); // nothing is expected to run
    expect(overallState([])).toBe("unknown");
  });
  it("counts states", () => {
    expect(stateCounts(["healthy", "healthy", "stale", "unknown"])).toEqual({ healthy: 2, stale: 1, failed: 0, unknown: 1, not_tracked: 0 });
  });
});

describe("history helpers", () => {
  it("counts consecutive failures from the newest, skipping a run in progress", () => {
    expect(consecutiveFailures([{ status: "failed" }, { status: "failed" }, { status: "success" }, { status: "failed" }])).toBe(2);
    expect(consecutiveFailures([{ status: "running" }, { status: "failed" }, { status: "success" }])).toBe(1);
    expect(consecutiveFailures([{ status: "success" }, { status: "failed" }])).toBe(0);
    expect(consecutiveFailures([])).toBe(0);
  });
  it("finds gaps between successes longer than the threshold", () => {
    const t = (d: number) => new Date(Date.UTC(2026, 9, d));
    const gaps = syncGaps([t(1), t(2), t(3), t(7), t(8)], 2 * D, now);
    expect(gaps).toHaveLength(1);
    expect(gaps[0].hours).toBe(96);
    expect(syncGaps([t(1)], D, now)).toEqual([]);
  });
  it("can limit gaps to a recent window", () => {
    const t = (d: number) => new Date(Date.UTC(2026, 9, d));
    expect(syncGaps([t(1), t(10), t(20), t(30)], 2 * D, now, t(15))).toHaveLength(2);
  });
  it("reads processed counts from run summaries, and returns null rather than inventing one", () => {
    expect(jiraRecordsProcessed('{"issuesSynced":42}')).toBe(42);
    expect(jiraRecordsProcessed("{}")).toBeNull();
    expect(jiraRecordsProcessed("not json")).toBeNull();
    expect(jiraRecordsProcessed(null)).toBeNull();
    expect(githubRecordsProcessed('{"events_persisted":7,"prs":1}')).toBe(7);
    expect(githubRecordsProcessed('{"prs":2,"commits":3}')).toBe(5);
    expect(githubRecordsProcessed('{"repos":4}')).toBeNull();
  });
  it("shortens error text on one line", () => {
    expect(truncateError("a\n  b")).toBe("a b");
    expect(truncateError("word ".repeat(100))!.length).toBe(240);
    expect(truncateError(null)).toBeNull();
  });
});

describe("quality checks", () => {
  it("shows ok at zero and the check's own severity above it", () => {
    const def = QUALITY_CHECKS.find((c) => c.id === "issues_missing_project")!;
    expect(severityFor(def, 0)).toBe("ok");
    expect(severityFor(def, 3)).toBe("error");
  });
  it("has unique ids", () => {
    expect(new Set(QUALITY_CHECKS.map((c) => c.id)).size).toBe(QUALITY_CHECKS.length);
  });
});

describe("schedules that can slip a day", () => {
  it("custom every-N-days and monthly gates allow one extra day before a source counts as stale", () => {
    const custom = jiraExpectedInterval({ enabled: true, frequency: "custom", weekdays: [], customDays: 3 });
    expect(custom).toMatchObject({ ms: 3 * D, slackMs: D });
    expect(jiraExpectedInterval({ enabled: true, frequency: "monthly", weekdays: [], customDays: 1 })).toMatchObject({ ms: 30 * D, slackMs: D });
    // a daily schedule is gated by the calendar date, not by elapsed time, so it gets none
    expect(jiraExpectedInterval({ enabled: true, frequency: "daily", weekdays: [], customDays: 1 })).not.toHaveProperty("slackMs");
    expect(jiraExpectedInterval({ enabled: true, frequency: "custom", weekdays: [], customDays: 1 })).not.toHaveProperty("slackMs");
  });
  it("a 3-day source whose sync slipped to day 4 is still healthy, and one at day 5 is stale", () => {
    const interval = jiraExpectedInterval({ enabled: true, frequency: "custom", weekdays: [], customDays: 3 });
    const at = (ms: number) => evaluateSource(base({ interval, lastSuccessAt: ago(ms), lastAttempt: null }), now).state;
    expect(at(3 * D + 20 * H)).toBe("healthy");
    expect(at(5 * D)).toBe("stale");
  });
});

describe("sanitizeError", () => {
  const clean = (text: string) => sanitizeError(text);
  // Secret-shaped test values are assembled at run time so that no real-looking credential sits in the source (secret scanners).
  const j = (...parts: string[]) => parts.join("");
  const fake = {
    bearer: j("Bear", "er ", "q".repeat(20)),
    kv: j("tok", "en=", "z9".repeat(8)),
    ghp: j("gh", "p_", "a".repeat(36)),
    pat: j("github", "_pat_", "B".repeat(40)),
    atlassian: j("AT", "ATT3x", "z".repeat(30)),
    jwt: j("ey", "J", "h".repeat(12), ".", "ey", "J", "s".repeat(12), ".", "t".repeat(14)),
    opaque: "Q".repeat(48),
  };
  it("leaves an ordinary message alone", () => {
    expect(clean("orphaned: exceeded max run duration")).toBe("orphaned: exceeded max run duration");
    expect(clean("Jira responded 429 Too Many Requests")).toBe("Jira responded 429 Too Many Requests");
  });
  it("removes credentials in the usual shapes", () => {
    expect(clean(`Authorization: ${fake.bearer}`)).not.toMatch(/q{8}/);
    expect(clean(`request failed ${fake.kv}`)).toBe("request failed token=[redacted]");
    expect(clean(j('{"api_', 'key":"', "w".repeat(12), '"}'))).not.toMatch(/w{6}/);
    expect(clean(`bad ${fake.ghp}`)).toBe("bad [redacted]");
    expect(clean(fake.pat)).toBe("[redacted]");
    expect(clean(fake.atlassian)).toBe("[redacted]");
    expect(clean(`jwt ${fake.jwt}`)).toBe("jwt [redacted]");
    expect(clean(`opaque ${fake.opaque}`)).toBe("opaque [redacted]");
  });
  it("removes credentials and query strings from URLs", () => {
    const url = j("https://", "who:", "p".repeat(8), "@example.atlassian.net/rest/api?jql=x&", fake.kv);
    expect(clean(`GET ${url} failed`)).toBe("GET https://[redacted]@example.atlassian.net/rest/api?[redacted] failed");
  });
  it("removes personal addresses, filesystem paths and network addresses", () => {
    expect(clean("no access for jane.doe@allofresh.id")).toBe("no access for [email]");
    expect(clean("ENOENT /app/.next/server/chunks/x.js:12")).toBe("ENOENT [path]:12");
    expect(clean("connect ECONNREFUSED 192.168.5.2:5432")).toBe("connect ECONNREFUSED [address]");
  });
  it("is applied before the error is shortened, so a secret cut in half cannot survive", () => {
    const out = truncateError("x ".repeat(110) + ["tok", "en="].join("") + "S".repeat(30), 240)!;
    expect(out).not.toMatch(/S{5}/);
    expect(out.length).toBeLessThanOrEqual(240);
  });
});
