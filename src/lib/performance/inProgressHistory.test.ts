import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PerfConfig } from "./config";

const queryRaw = vi.fn();
vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: (...a: unknown[]) => queryRaw(...a) }, syncDb: () => ({}) }));
vi.mock("@/lib/settings", () => ({ getAllSettings: async () => ({}), getSetting: async () => undefined }));
const { resolveInProgress, historyIsStale, loadInProgressByKey, loadInProgressSecondsByKey, withHistoryInProgress } = await import("./inProgressHistory");
const { extractFieldEvents } = await import("./historyEvents");
const { isInProgressUnknown } = await import("./inProgressQuality");
import { OPUS_2256, OPUS_2257, OPUS_2260, OPUS_2261, type Hist } from "./statusHistory.fixtures";

const cfg = { inProgressStatusNamePatterns: ["progress"], excludedStatusPatterns: ["cancel"] } as unknown as PerfConfig;
const NOW = Date.parse("2026-11-17T00:00:00Z");

type T = { at: string; from: string | null; to: string };
const tr = (at: string, from: string | null, to: string): T => ({ at: new Date(at).toISOString(), from, to });

const transitionsOf = (histories: Hist[]): T[] => extractFieldEvents(histories).filter((e) => e.fieldKey === "status").map((e) => ({ at: e.at, from: e.from, to: e.to ?? "Unknown Status" }));
describe("resolveInProgress: the rules", () => {
  it("a finished period is exit minus entry", () => {
    const r = resolveInProgress("complete", [tr("2026-01-01T10:00:00Z", "To Do", "In Progress"), tr("2026-01-01T14:00:00Z", "In Progress", "In review")], "2026-01-01", "In review", cfg, NOW);
    expect(r).toEqual({ seconds: 4 * 3600, quality: "calculated" });
  });

  it("several periods add up, however many other statuses sit between them", () => {
    const r = resolveInProgress(
      "complete",
      [
        tr("2026-01-01T10:00:00Z", "To Do", "In Progress"),
        tr("2026-01-01T12:00:00Z", "In Progress", "In review"),
        tr("2026-01-02T09:00:00Z", "In review", "In Progress"),
        tr("2026-01-02T10:00:00Z", "In Progress", "To Do"),
        tr("2026-01-03T09:00:00Z", "To Do", "In Progress"),
        tr("2026-01-03T12:00:00Z", "In Progress", "Done"),
      ],
      "2026-01-01",
      "Done",
      cfg,
      NOW
    );
    expect(r).toEqual({ seconds: (2 + 1 + 3) * 3600, quality: "calculated" });
  });

  it("an issue in progress now counts up to now and is marked active", () => {
    const r = resolveInProgress("complete", [tr("2026-11-16T22:00:00Z", "To Do", "In Progress")], "2026-11-16", "In Progress", cfg, NOW);
    expect(r).toEqual({ seconds: 2 * 3600, quality: "active" });
  });

  it("an active issue that was also in progress earlier adds both", () => {
    const r = resolveInProgress(
      "complete",
      [tr("2026-11-15T00:00:00Z", "To Do", "In Progress"), tr("2026-11-15T01:00:00Z", "In Progress", "To Do"), tr("2026-11-16T22:00:00Z", "To Do", "In Progress")],
      "2026-11-15",
      "In Progress",
      cfg,
      NOW
    );
    expect(r).toEqual({ seconds: 3 * 3600, quality: "active" });
  });

  it("an issue that stays To Do is a verified zero, not unknown", () => {
    expect(resolveInProgress("complete", [], "2026-11-13", "To Do", cfg, NOW)).toEqual({ seconds: 0, quality: "verified_zero" });
  });

  it("an issue created in an in-progress status that never changed counts from its exact creation instant", () => {
    const r = resolveInProgress("complete", [], "2026-11-16T00:00:00.000Z", "In Progress", cfg, NOW);
    expect(r).toEqual({ seconds: 24 * 3600, quality: "active" });
  });

  it("an issue that STARTED In Progress is bounded by its creation instant, to the second (not by a calendar day)", () => {
    // created 15:00+07:00 (08:00Z), left In Progress at 11:30Z: 3h30m, not "since 07:00 that day"
    const r = resolveInProgress("complete", [{ at: "2026-11-16T11:30:00.000Z", from: "In Progress", to: "In review" }], "2026-11-16T15:00:00.000+0700", "In review", cfg, NOW);
    expect(r).toEqual({ seconds: 3.5 * 3600, quality: "calculated" });
  });

  it("an issue that started In Progress with an unknown creation instant is incomplete, never a guess", () => {
    const moved = resolveInProgress("complete", [{ at: "2026-11-16T11:30:00.000Z", from: "In Progress", to: "In review" }], null, "In review", cfg, NOW);
    expect(moved).toEqual({ seconds: null, quality: "incomplete" });
    expect(resolveInProgress("complete", [], null, "In Progress", cfg, NOW)).toEqual({ seconds: null, quality: "incomplete" });
  });

  it("the creation instant is irrelevant (and not needed) for an issue that started in any other status", () => {
    const r = resolveInProgress("complete", [tr("2026-01-01T10:00:00Z", "To Do", "In Progress"), tr("2026-01-01T12:00:00Z", "In Progress", "Done")], null, "Done", cfg, NOW);
    expect(r).toEqual({ seconds: 2 * 3600, quality: "calculated" });
  });

  it("moving straight between statuses that are not In Progress adds nothing", () => {
    const r = resolveInProgress("complete", [tr("2026-01-01T10:00:00Z", "To Do", "In review"), tr("2026-01-01T11:00:00Z", "In review", "Done")], "2026-01-01", "Done", cfg, NOW);
    expect(r).toEqual({ seconds: 0, quality: "verified_zero" });
  });

  it("an excluded status (cancelled) is not In Progress even if its name matches a pattern", () => {
    const r = resolveInProgress("complete", [tr("2026-01-01T10:00:00Z", "To Do", "Cancelled in progress"), tr("2026-01-01T12:00:00Z", "Cancelled in progress", "Done")], "2026-01-01", "Done", cfg, NOW);
    expect(r.quality).toBe("verified_zero");
  });

  it("missing, partial or unavailable history is incomplete with NO figure, never a zero", () => {
    for (const cov of [null, "partial", "unavailable"] as const) {
      // Even when some events happen to be stored, a number from an incomplete history is not offered.
      const r = resolveInProgress(cov, [tr("2026-01-01T10:00:00Z", "To Do", "In Progress")], "2026-01-01", "In Progress", cfg, NOW);
      expect(r).toEqual({ seconds: null, quality: "incomplete" });
    }
    expect(resolveInProgress(null, [], "2026-01-01", "To Do", cfg, NOW)).toEqual({ seconds: null, quality: "incomplete" });
  });

  it("events with the same instant keep their stored order and add no phantom time", () => {
    const same = "2026-01-01T10:00:00Z";
    const r = resolveInProgress("complete", [tr(same, "To Do", "In Progress"), tr(same, "In Progress", "In review"), tr("2026-01-01T12:00:00Z", "In review", "Done")], "2026-01-01", "Done", cfg, NOW);
    expect(r).toEqual({ seconds: 0, quality: "verified_zero" });
  });

  it("orders by the instant, not the text, so offsets cannot reorder events", () => {
    // 10:00+07:00 is 03:00Z, which is BEFORE 05:00Z although "10:00" sorts after "05:00" as text.
    const r = resolveInProgress(
      "complete",
      [{ at: "2026-01-01T05:00:00Z", from: "In Progress", to: "Done" }, { at: "2026-01-01T10:00:00+07:00", from: "To Do", to: "In Progress" }],
      "2026-01-01",
      "Done",
      cfg,
      NOW
    );
    expect(r).toEqual({ seconds: 2 * 3600, quality: "calculated" });
  });

  it("is the same whatever zone the events were written in, and across a clock change", () => {
    const utc = resolveInProgress("complete", [tr("2026-03-29T00:30:00Z", "To Do", "In Progress"), tr("2026-03-29T03:30:00Z", "In Progress", "Done")], "2026-03-29", "Done", cfg, NOW);
    const berlin = resolveInProgress("complete", [{ at: "2026-03-29T01:30:00+01:00", from: "To Do", to: "In Progress" }, { at: "2026-03-29T05:30:00+02:00", from: "In Progress", to: "Done" }], "2026-03-29", "Done", cfg, NOW);
    expect(utc.seconds).toBe(3 * 3600);
    expect(berlin.seconds).toBe(3 * 3600); // 01:30+01:00 -> 05:30+02:00 spans the spring-forward hour but is still 3 real hours
  });
});

describe("regression: the OPUS reference issues, from Jira's own changelog timestamps", () => {
  const run = (h: Hist[], created: string, now = NOW) => resolveInProgress("complete", transitionsOf(h), created, "In review", cfg, now);
  it("OPUS-2257: In Progress 09:18:45 to In review 11:20:38 is about 2h02m", () => {
    const r = run(OPUS_2257, "2026-11-13");
    expect(r.quality).toBe("calculated");
    expect(r.seconds).toBe(Math.round((Date.parse("2026-11-13T11:20:38.479+0700") - Date.parse("2026-11-13T09:18:45.832+0700")) / 1000));
    expect(r.seconds! / 3600).toBeCloseTo(2.03, 2);
  });
  it("OPUS-2260: 09:56:45 to 11:00:39 is about 1h04m", () => {
    const r = run(OPUS_2260, "2026-11-13");
    expect(r.quality).toBe("calculated");
    expect(r.seconds! / 3600).toBeCloseTo(1.06, 2);
  });
  it("OPUS-2256 (about 1h01m) and OPUS-2261 (about 2h06m)", () => {
    expect(run(OPUS_2256, "2026-11-13").seconds! / 3600).toBeCloseTo(1.02, 2);
    expect(run(OPUS_2261, "2026-11-13").seconds! / 3600).toBeCloseTo(2.1, 2);
  });
  it("OPUS-2258 and OPUS-2259 never changed status: a verified zero, not missing history", () => {
    expect(resolveInProgress("complete", [], "2026-11-13", "To Do", cfg, NOW)).toEqual({ seconds: 0, quality: "verified_zero" });
  });
  it("the same issues with no stored history are NOT reported as zero", () => {
    expect(resolveInProgress(null, [], "2026-11-13", "In review", cfg, NOW)).toEqual({ seconds: null, quality: "incomplete" });
  });
});

describe("loadInProgressByKey / withHistoryInProgress (database reads mocked)", () => {
  type Cov = { issueKey: string; status: string };
  type Ev = { issueKey: string; eventAt: Date; fromValue: string | null; toValue: string | null };
  const db = (cov: Cov[], ev: Ev[]) =>
    queryRaw.mockImplementation(async (strings: TemplateStringsArray) => String(strings).includes("jira_issue_history_coverage") ? cov : ev);
  const events = (key: string, h: Hist[]): Ev[] => transitionsOf(h).map((t) => ({ issueKey: key, eventAt: new Date(t.at), fromValue: t.from, toValue: t.to }));
  beforeEach(() => queryRaw.mockReset());

  it("gives every key an answer: figures where history is complete, incomplete where it is not", async () => {
    db(
      [{ issueKey: "OPUS-2257", status: "complete" }, { issueKey: "OPUS-2258", status: "complete" }, { issueKey: "OPUS-2999", status: "partial" }],
      events("OPUS-2257", OPUS_2257)
    );
    const out = await loadInProgressByKey(["OPUS-2257", "OPUS-2258", "OPUS-2999", "OPUS-3000"], cfg, NOW, new Map([["OPUS-2258", "To Do"]]));
    expect(out.get("OPUS-2257")?.quality).toBe("calculated");
    expect(out.get("OPUS-2258")).toEqual({ seconds: 0, quality: "verified_zero" });
    expect(out.get("OPUS-2999")).toEqual({ seconds: null, quality: "incomplete" });
    expect(out.get("OPUS-3000")).toEqual({ seconds: null, quality: "incomplete" }); // never captured
  });

  it("uses two queries however many issues are asked about (no per-issue queries)", async () => {
    db([{ issueKey: "A-1", status: "complete" }, { issueKey: "A-2", status: "complete" }], []);
    await loadInProgressByKey(["A-1", "A-2", "A-3", "A-4", "A-5"], cfg, NOW);
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it("reads no events at all when nothing is complete", async () => {
    db([], []);
    await loadInProgressByKey(["A-1"], cfg, NOW);
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it("a duplicate key (moved issue) takes the best coverage", async () => {
    db([{ issueKey: "A-1", status: "unavailable" }, { issueKey: "A-1", status: "complete" }], []);
    const out = await loadInProgressByKey(["A-1"], cfg, NOW, new Map([["A-1", "To Do"]]));
    expect(out.get("A-1")?.quality).toBe("verified_zero");
  });

  it("back-compat seconds map leaves out issues that have no figure", async () => {
    db([{ issueKey: "OPUS-2257", status: "complete" }], events("OPUS-2257", OPUS_2257));
    const m = await loadInProgressSecondsByKey(["OPUS-2257", "OPUS-1"], cfg, NOW);
    expect([...m.keys()]).toEqual(["OPUS-2257"]);
  });

  it("withHistoryInProgress sets figures and quality, keeps the stored value when incomplete, and leaves other people's issues alone", async () => {
    db([{ issueKey: "OPUS-2257", status: "complete" }, { issueKey: "OPUS-2258", status: "complete" }], events("OPUS-2257", OPUS_2257));
    type Issue = { issueKey: string; assigneeId: number; statusName: string | null; createdDate: string | null; inProgressSeconds: number | null; inProgressQuality?: import("./inProgressQuality").InProgressQuality };
    const issues: Issue[] = [
      { issueKey: "OPUS-2257", assigneeId: 62, statusName: "In review", createdDate: "2026-11-13", inProgressSeconds: null },
      { issueKey: "OPUS-2258", assigneeId: 62, statusName: "To Do", createdDate: "2026-11-13", inProgressSeconds: null },
      { issueKey: "OPUS-1111", assigneeId: 62, statusName: "In review", createdDate: "2026-11-13", inProgressSeconds: 600 },
      { issueKey: "OTHER-1", assigneeId: 7, statusName: "To Do", createdDate: null, inProgressSeconds: 5 },
    ];
    const out = await withHistoryInProgress(issues, new Set([62]), cfg);
    const by = Object.fromEntries(out.map((i) => [i.issueKey, i]));
    expect(by["OPUS-2257"].inProgressQuality).toBe("calculated");
    expect(by["OPUS-2257"].inProgressSeconds).toBeGreaterThan(7000);
    expect(by["OPUS-2258"]).toMatchObject({ inProgressSeconds: 0, inProgressQuality: "verified_zero" });
    expect(by["OPUS-1111"]).toMatchObject({ inProgressSeconds: 600, inProgressQuality: "incomplete" }); // stored column kept, flagged
    expect(by["OTHER-1"]).toEqual(issues[3]); // not asked about
  });

  it("carries when an issue entered and left In Progress, and omits both where they do not exist", async () => {
    const ev = (key: string, rows: [string, string, string][]) => rows.map(([at, f, t]) => ({ issueKey: key, eventAt: new Date(at), fromValue: f, toValue: t }));
    db(
      [{ issueKey: "DONE-1", status: "complete" }, { issueKey: "OPEN-1", status: "complete" }, { issueKey: "NEVER-1", status: "complete" }, { issueKey: "PART-1", status: "partial" }],
      [
        ...ev("DONE-1", [["2026-03-14T02:00:00Z", "To Do", "In Progress"], ["2026-03-16T03:00:00Z", "In Progress", "Done"]]),
        ...ev("OPEN-1", [["2026-03-14T02:00:00Z", "To Do", "In Progress"]]),
      ]
    );
    const out = await loadInProgressByKey(["DONE-1", "OPEN-1", "NEVER-1", "PART-1"], cfg, NOW, new Map([["NEVER-1", "To Do"]]));
    expect(out.get("DONE-1")).toMatchObject({ quality: "calculated", enteredAt: "2026-03-14T02:00:00.000Z", leftAt: "2026-03-16T03:00:00.000Z" });
    expect(out.get("OPEN-1")).toMatchObject({ quality: "active", enteredAt: "2026-03-14T02:00:00.000Z" });
    expect(out.get("OPEN-1")).not.toHaveProperty("leftAt"); // still there
    expect(out.get("NEVER-1")).toEqual({ seconds: 0, quality: "verified_zero" }); // never entered: no dates
    expect(out.get("PART-1")).toEqual({ seconds: null, quality: "incomplete" }); // unknown history: no dates, not guessed
  });

  it("carries the exact In Progress stretches, the open one ending at now", async () => {
    db(
      [{ issueKey: "DONE-1", status: "complete" }, { issueKey: "OPEN-1", status: "complete" }],
      [
        { issueKey: "DONE-1", eventAt: new Date("2026-03-14T02:00:00Z"), fromValue: "To Do", toValue: "In Progress" },
        { issueKey: "DONE-1", eventAt: new Date("2026-03-16T03:00:00Z"), fromValue: "In Progress", toValue: "Done" },
        { issueKey: "OPEN-1", eventAt: new Date("2026-11-16T02:00:00Z"), fromValue: "To Do", toValue: "In Progress" },
      ]
    );
    const out = await loadInProgressByKey(["DONE-1", "OPEN-1"], cfg, NOW, new Map());
    expect(out.get("DONE-1")?.intervals).toEqual([[Date.parse("2026-03-14T02:00:00Z"), Date.parse("2026-03-16T03:00:00Z")]]);
    expect(out.get("OPEN-1")?.intervals).toEqual([[Date.parse("2026-11-16T02:00:00Z"), NOW]]);
  });

  it("withHistoryInProgress passes the dates through to the issue", async () => {
    db([{ issueKey: "D-1", status: "complete" }], [{ issueKey: "D-1", eventAt: new Date("2026-03-14T02:00:00Z"), fromValue: "To Do", toValue: "In Progress" }, { issueKey: "D-1", eventAt: new Date("2026-03-16T03:00:00Z"), fromValue: "In Progress", toValue: "Done" }]);
    const out = await withHistoryInProgress([{ issueKey: "D-1", assigneeId: 1, statusName: "Done" }], new Set([1]), cfg);
    expect(out[0]).toMatchObject({ inProgressEnteredAt: "2026-03-14T02:00:00.000Z", inProgressLeftAt: "2026-03-16T03:00:00.000Z" });
  });

  it("returns the very same list when nobody matches", async () => {
    const issues = [{ issueKey: "A-1", assigneeId: 1 }];
    expect(await withHistoryInProgress(issues, new Set([2]), cfg)).toBe(issues);
    expect(queryRaw).not.toHaveBeenCalled();
  });
});

describe("what the page shows", () => {
  it("shows n/a only for incomplete history with no figure", () => {
    expect(isInProgressUnknown("incomplete", 0)).toBe(true);
    expect(isInProgressUnknown("incomplete", undefined)).toBe(true);
    expect(isInProgressUnknown("incomplete", 1.5)).toBe(false); // a stored figure exists: show it
    expect(isInProgressUnknown("verified_zero", 0)).toBe(false); // a real zero is shown as 0
    expect(isInProgressUnknown("active", 0.2)).toBe(false);
    expect(isInProgressUnknown(undefined, 0)).toBe(false); // no history consulted: unchanged behaviour
  });
});

describe("stale history: a complete capture older than the issue's last change gives no figure (FIN-1012 / OD-3522 on production, 2026-11-19)", () => {
  // Real shape: captured 2026-11-07, 26 changelog entries and no status change; the issue then moved To Do -> In Progress on 2026-11-18.
  const CAPTURED = Date.parse("2026-11-07T00:07:19Z");
  const CREATED = "2026-08-04T07:49:32.703Z";
  const MOVED = Date.parse("2026-11-18T03:16:52Z");
  const now = Date.parse("2026-11-19T01:00:00Z");

  it("a genuinely created-in-progress issue (the first recorded change leaves In Progress) counts from its creation instant: the rule behind the creation start", () => {
    const r = resolveInProgress("complete", [tr("2026-03-01T09:00:00Z", "In Progress", "Done")], "2026-03-01T01:00:00Z", "Done", cfg, NOW);
    expect(r).toEqual({ seconds: 8 * 3600, quality: "calculated" });
    // ...and without a creation instant that stretch cannot be bounded: unknown, never a guess
    expect(resolveInProgress("complete", [tr("2026-03-01T09:00:00Z", "In Progress", "Done")], null, "Done", cfg, NOW)).toEqual({ seconds: null, quality: "incomplete" });
  });
  it("historyIsStale: no status change recorded, In Progress now, updated after the capture", () => {
    expect(historyIsStale([], "In Progress", cfg, CAPTURED, MOVED)).toBe(true);
  });
  it("is not stale when the issue was last updated before the capture (it really was In Progress from creation)", () => {
    expect(historyIsStale([], "In Progress", cfg, CAPTURED, CAPTURED - 1000)).toBe(false);
  });
  it("a To Do issue updated after the capture is not stale: nothing in its figure depends on it (zero either way)", () => {
    expect(historyIsStale([], "To Do", cfg, CAPTURED, MOVED)).toBe(false);
  });
  it("is stale when the last recorded change was INTO In Progress but the issue is not In Progress now (the open stretch is invalid)", () => {
    const t = [tr("2026-11-06T09:00:00Z", "To Do", "In Progress")];
    expect(historyIsStale(t, "Done", cfg, CAPTURED, MOVED)).toBe(true);
    expect(historyIsStale(t, "Waiting for acceptance", cfg, CAPTURED, MOVED)).toBe(true);
    expect(historyIsStale(t, " in progress ", cfg, CAPTURED, MOVED)).toBe(false);
    expect(historyIsStale(t, "On Progress", cfg, CAPTURED, MOVED)).toBe(false); // still an In Progress status: the stretch continues
  });
  it("is NOT stale when it merely missed a later move that does not inflate it (a lower bound keeps its figure)", () => {
    expect(historyIsStale([tr("2026-11-06T09:00:00Z", "In Progress", "In review")], "Done", cfg, CAPTURED, MOVED)).toBe(false);
  });
  it("cannot tell without a current status, so the history is taken as it is", () => {
    expect(historyIsStale([tr("2026-11-06T09:00:00Z", "To Do", "In Progress")], null, cfg, CAPTURED, MOVED)).toBe(false);
  });
  it("resolveInProgress: stale means incomplete (n/a), never the creation-to-now figure it would otherwise give", () => {
    const wrong = resolveInProgress("complete", [], CREATED, "In Progress", cfg, now);
    expect(wrong.quality).toBe("active");
    expect(wrong.seconds).toBeGreaterThan(2500 * 3600); // the 2,573 h credited to an issue that sat in To Do until 11-18
    expect(resolveInProgress("complete", [], CREATED, "In Progress", cfg, now, true)).toEqual({ seconds: null, quality: "incomplete" });
  });
  it("loadInProgressByKey: the two production shapes come back incomplete, a genuine created-in-progress issue keeps its figure", async () => {
    queryRaw.mockReset();
    const cap = new Date(CAPTURED);
    queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const q = String(strings);
      if (q.includes("jira_issue_history_coverage")) return ["FIN-1012", "REAL-1", "DONE-9"].map((issueKey) => ({ issueKey, status: "complete", capturedAt: cap }));
      if (q.includes("jira_issues")) {
        return [
          { issueKey: "FIN-1012", createdAt: new Date(CREATED), updatedAt: new Date(MOVED) },
          { issueKey: "REAL-1", createdAt: new Date("2026-10-01T02:00:00Z"), updatedAt: new Date(CAPTURED - 86400000) },
        ];
      }
      return [{ issueKey: "DONE-9", eventAt: new Date("2026-11-06T09:00:00Z"), fromValue: "To Do", toValue: "In Progress" }];
    });
    const out = await loadInProgressByKey(["FIN-1012", "REAL-1", "DONE-9"], cfg, now, new Map([["FIN-1012", "In Progress"], ["REAL-1", "In Progress"], ["DONE-9", "Done"]]));
    expect(out.get("FIN-1012")).toEqual({ seconds: null, quality: "incomplete" });
    expect(out.get("REAL-1")?.quality).toBe("active"); // history captured after its last update: trusted
    expect(out.get("DONE-9")).toEqual({ seconds: null, quality: "incomplete" }); // last recorded In Progress, Done now: moved after capture
  });
});
