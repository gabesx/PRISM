import { describe, expect, it, vi } from "vitest";
import { buildGroupForm } from "./workloadProjects";
import { defaultTemplate, emptyProfile, issueProgressHours, projectRowsForPerson, rowProgressHours, type ProgressView } from "./workloadAnalysis";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 10, 15));

// Local times in Asia/Jakarta (+07:00), the app's zone.
const at = (iso: string) => Date.parse(`${iso}+07:00`);
const WED_NOON: [number, number] = [at("2026-03-04T11:00:00"), at("2026-03-04T14:00:00")]; // 3 h elapsed; 2 h without lunch (12-13)
const SAT: [number, number] = [at("2026-03-07T10:00:00"), at("2026-03-07T12:00:00")]; // 2 h, a Saturday: no working hours
const NIGHT: [number, number] = [at("2026-03-05T19:00:00"), at("2026-03-05T21:00:00")]; // 2 h after 17:00

const issue = (over: Record<string, unknown> = {}) => ({
  issueKey: "AF-1", summary: "s", statusName: "Done", typeName: "Task", assigneeId: 1, excluded: false,
  parentKey: "E-1", parentSummary: "Checkout", storyPoint: 5, estimatedStoryPoint: null,
  inProgressQuality: "calculated" as const, ...over,
});
const withSpans = (spans: [number, number][], over: Record<string, unknown> = {}) =>
  issue({ inProgressSeconds: spans.reduce((n, [a, b]) => n + (b - a) / 1000, 0), inProgressIntervals: spans, inProgressEnteredAt: new Date(spans[0][0]).toISOString(), ...over });

const members = [{ id: 1, name: "Aziz" }, { id: 2, name: "Bella" }];
const template = defaultTemplate();
const base = { members, profiles: new Map([[1, emptyProfile()], [2, emptyProfile()]]), entriesByPerson: new Map(), template, year: 2026, today: "2026-11-15", holidays: [], leaveDatesByPerson: new Map() };
const issues = [
  withSpans([WED_NOON, SAT, NIGHT], { issueKey: "AF-1" }), // Aziz, Checkout, three stretches: ONE issue
  withSpans([WED_NOON], { issueKey: "AF-2", statusName: "In Progress", isInProgressNow: true, inProgressQuality: "active" }), // Aziz, Checkout, now
  withSpans([NIGHT], { issueKey: "AF-3", assigneeId: 2, parentSummary: "Alpha", statusName: "In Progress", isInProgressNow: true, inProgressQuality: "active" }), // Bella, other epic
  issue({ issueKey: "AF-4", assigneeId: 2, parentSummary: "Alpha", inProgressQuality: "incomplete" }), // no known history
  issue({ issueKey: "AF-5", assigneeId: 2, parentSummary: "Alpha", statusName: "To Do", inProgressQuality: "verified_zero", inProgressSeconds: 0 }),
];
const view = (over: Partial<ProgressView>): ProgressView => ({ mode: "0817", skipLunch: false, ...over });

describe("buildGroupForm In Progress count", () => {
  it("counts distinct issues now and in the year, per epic and in total, and the total is the sum of the epics", () => {
    const f = buildGroupForm({ ...base, issues });
    expect(f.inProgressCount).toEqual({ now: 2, hadTime: 3, unknownHistory: 1, issues: 5 });
    const byEpic = Object.fromEntries(f.projectRows.map((r) => [r.summary, [r.inProgressNowCount, r.inProgressHadCount]]));
    expect(byEpic).toEqual({ Alpha: [1, 1], Checkout: [1, 2] }); // AF-1's three stretches are one issue
    // cross-project aggregation: an issue sits in one epic, so the epics add up to the total
    expect(f.projectRows.reduce((n, r) => n + (r.inProgressNowCount ?? 0), 0)).toBe(f.inProgressCount.now);
    expect(f.projectRows.reduce((n, r) => n + (r.inProgressHadCount ?? 0), 0)).toBe(f.inProgressCount.hadTime);
  });

  it("a repeated issue (duplicate history rows) is one issue", () => {
    const f = buildGroupForm({ ...base, issues: [...issues, { ...issues[1] }] });
    expect(f.inProgressCount).toEqual({ now: 2, hadTime: 3, unknownHistory: 1, issues: 5 });
  });

  it("only counts the year's entries: a stretch that began in another year is not had time in this one", () => {
    const old = withSpans([[at("2025-12-20T10:00:00"), at("2025-12-20T12:00:00")]], { issueKey: "AF-9" });
    expect(buildGroupForm({ ...base, issues: [old] }).inProgressCount.hadTime).toBe(0);
    expect(buildGroupForm({ ...base, year: 2025, today: "2026-11-15", issues: [old] }).inProgressCount.hadTime).toBe(1);
  });

  it("leaves out the issues of members not employed that year, like every other figure", () => {
    const gone = new Map(base.profiles).set(2, { ...emptyProfile(), resignDate: "2025-06-30" });
    const f = buildGroupForm({ ...base, profiles: gone, issues });
    expect(f.members.map((m) => m.name)).toEqual(["Aziz"]);
    expect(f.inProgressCount).toEqual({ now: 1, hadTime: 2, unknownHistory: 0, issues: 2 });
  });

  it("has zero counts for no members and for a member with zero capacity (joins after today), without errors", () => {
    expect(buildGroupForm({ ...base, members: [], issues }).inProgressCount).toEqual({ now: 0, hadTime: 0, unknownHistory: 0, issues: 0 });
    const future = new Map([[1, { ...emptyProfile(), firstJoin: "2026-12-01" }]]);
    const f = buildGroupForm({ ...base, members: [members[0]], profiles: future, issues: [issues[0]] });
    expect(f.summary.manPower.taken).toBe(0);
    expect(Number.isFinite(f.projectSubtotal)).toBe(true);
    expect(f.inProgressCount.issues).toBe(1);
  });

  it("records how many issues each member has, so a member with none can be told apart", () => {
    const f = buildGroupForm({ ...base, issues: [issues[0], issues[1]] }); // only Aziz has issues
    expect(f.members.map((m) => [m.name, m.issues])).toEqual([["Aziz", 2], ["Bella", 0]]);
    expect(f.summary.manPower.expected).toBe(2); // Bella still counts at full headcount: the existing rule, unchanged
  });

  it("the counts do not change with the working-hours choice, which only changes hours", () => {
    const f = buildGroupForm({ ...base, issues });
    const a = f.projectRows.map((r) => [r.key, r.inProgressNowCount, r.inProgressHadCount]);
    for (const v of [view({ mode: "elapsed" }), view({ mode: "0918" }), view({ mode: "0817", skipLunch: true })]) {
      f.projectRows.forEach((r) => rowProgressHours(r, v));
      expect(f.projectRows.map((r) => [r.key, r.inProgressNowCount, r.inProgressHadCount])).toEqual(a);
    }
  });

  it("adds nothing to the existing figures: everything else is what it was", () => {
    const stripped = issues.map((i) => ({ ...i, isInProgressNow: undefined }));
    const a = buildGroupForm({ ...base, issues });
    const b = buildGroupForm({ ...base, issues: stripped });
    const clean = (f: ReturnType<typeof buildGroupForm>) => ({ ...f, inProgressCount: undefined, projectRows: f.projectRows.map((r) => ({ ...r, inProgressNowCount: undefined, inProgressHadCount: undefined, issues: r.issues.map((i) => ({ ...i, inProgressNow: undefined })) })) });
    expect(clean(a)).toEqual(clean(b));
    expect(a.projectSubtotal).toBeCloseTo(a.projectHours / 11, 1); // the existing divisor: the months so far
    expect(a.summary.manPower.expected).toBe(2); // the existing expected headcount: the members
  });
});

describe("In Progress hours under the working-hours choice reconcile across levels", () => {
  const f = buildGroupForm({ ...base, issues });
  const checkout = f.projectRows.find((r) => r.summary === "Checkout")!;
  const alpha = f.projectRows.find((r) => r.summary === "Alpha")!;

  it("elapsed: the epic's sum of its issues, unchanged", () => {
    expect(rowProgressHours(checkout, view({ mode: "elapsed" }))).toBe((3 + 2 + 2 + 3) /* AF-1: 3+2+2 h; AF-2: 3 h */);
    expect(checkout.inProgressHours).toBe(10);
    expect(rowProgressHours(alpha, view({ mode: "elapsed" }))).toBe(2); // AF-3; AF-4 is unknown (counts 0), AF-5 is a real zero
  });

  it("08:00-17:00 leaves out the Saturday and the evening; skipping lunch takes the hour out", () => {
    expect(rowProgressHours(checkout, view({ mode: "0817" }))).toBe(6); // AF-1 3 h + AF-2 3 h
    expect(rowProgressHours(checkout, view({ mode: "0817", skipLunch: true }))).toBe(4);
    expect(rowProgressHours(alpha, view({ mode: "0817" }))).toBe(0);
    expect(rowProgressHours(alpha, view({ mode: "0918" }))).toBe(0); // 19:00-21:00 is after 18:00 too
  });

  it("each level equals the sum of the level below, under every choice", () => {
    const personRows = [...projectRowsForPerson(issues, 1), ...projectRowsForPerson(issues, 2)];
    for (const v of [view({ mode: "elapsed" }), view({ mode: "0817" }), view({ mode: "0918", skipLunch: true }), view({ mode: "custom", custom: { startMin: 600, endMin: 900 } })]) {
      const members = personRows.reduce((n, r) => n + rowProgressHours(r, v), 0);
      const epics = f.projectRows.reduce((n, r) => n + rowProgressHours(r, v), 0);
      const issueLevel = f.projectRows.flatMap((r) => r.issues).reduce((n, i) => n + (issueProgressHours(i, v) ?? 0), 0);
      expect(epics).toBeCloseTo(members, 2);
      expect(issueLevel).toBeCloseTo(epics, 2); // the popup's issue rows add up to the epic rows
    }
    // under a custom window that is not valid yet no issue has a figure (null), never a made-up zero
    for (const i of f.projectRows.flatMap((r) => r.issues).filter((x) => x.inProgressQuality === "calculated" || x.inProgressQuality === "active")) {
      expect(issueProgressHours(i, view({ mode: "custom", custom: null }))).toBeNull();
    }
  });
});
