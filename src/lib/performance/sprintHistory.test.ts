import { describe, expect, it } from "vitest";
import { buildIntervals, classifyForSprint, deliveryState, extractSprintEvents, type ChangelogHistory } from "./sprintHistory";

const sp = (id: string, created: string, from: string, to: string): ChangelogHistory => ({ id, created, items: [{ fieldId: "customfield_10020", field: "Sprint", from, to }] });

describe("extractSprintEvents", () => {
  it("emits added/removed from the from/to id lists, ignoring other fields", () => {
    const ev = extractSprintEvents([
      { id: "2", created: "2026-01-02T00:00:00.000Z", items: [{ fieldId: "status", from: "1", to: "2" }] },
      sp("3", "2026-01-03T00:00:00.000Z", "10", "10, 11"),
      sp("4", "2026-01-04T00:00:00.000Z", "10, 11", "11"),
    ]);
    expect(ev.map((e) => [e.sprintId, e.action, e.historyId])).toEqual([[11, "added", "3"], [10, "removed", "4"]]);
  });
  it("orders by created then numeric id, not lexicographic id", () => {
    const t = "2026-01-03T00:00:00.000Z";
    const ev = extractSprintEvents([sp("100", t, "", "7"), sp("9", t, "7", "")]);
    expect(ev.map((e) => e.action)).toEqual(["removed", "added"]);
  });
  it("skips unparseable dates and non-numeric ids", () => {
    expect(extractSprintEvents([sp("1", "not a date", "", "5"), sp("2", "2026-01-01T00:00:00.000Z", "x", "abc")])).toEqual([]);
  });
});

describe("buildIntervals", () => {
  const created = "2026-01-01T00:00:00.000Z";
  it("joins an eventless current sprint at creation", () => {
    expect(buildIntervals([], created, [5])).toEqual([{ sprintId: 5, from: created, to: null, inferredStart: true }]);
  });
  it("treats a first event of removal as membership since creation", () => {
    const ev = extractSprintEvents([sp("1", "2026-01-05T00:00:00.000Z", "5", "")]);
    expect(buildIntervals(ev, created, [])).toEqual([{ sprintId: 5, from: created, to: "2026-01-05T00:00:00.000Z", inferredStart: true }]);
  });
  it("handles remove and re-add as two intervals", () => {
    const ev = extractSprintEvents([sp("1", "2026-01-02T00:00:00.000Z", "", "5"), sp("2", "2026-01-03T00:00:00.000Z", "5", ""), sp("3", "2026-01-04T00:00:00.000Z", "", "5")]);
    const iv = buildIntervals(ev, created, [5]);
    expect(iv.map((i) => [i.from, i.to])).toEqual([["2026-01-02T00:00:00.000Z", "2026-01-03T00:00:00.000Z"], ["2026-01-04T00:00:00.000Z", null]]);
  });
});

describe("classifyForSprint", () => {
  const start = "2026-02-01T00:00:00.000Z", end = "2026-02-15T00:00:00.000Z";
  const iv = (from: string, to: string | null) => [{ sprintId: 1, from, to, inferredStart: false }];
  it("committed and kept", () => expect(classifyForSprint(iv("2026-01-20T00:00:00.000Z", null), start, end)).toMatchObject({ committed: true, addedAfterStart: false, memberAtComplete: true }));
  it("added after start", () => expect(classifyForSprint(iv("2026-02-05T00:00:00.000Z", null), start, end)).toMatchObject({ committed: false, addedAfterStart: true, memberAtComplete: true }));
  it("removed before completion", () => expect(classifyForSprint(iv("2026-01-20T00:00:00.000Z", "2026-02-08T00:00:00.000Z"), start, end)).toMatchObject({ committed: true, removedBeforeComplete: true, memberAtComplete: false }));
  it("added after the sprint completed is not scope", () => expect(classifyForSprint(iv("2026-02-20T00:00:00.000Z", null), start, end)).toMatchObject({ committed: false, addedAfterStart: false }));
  it("removed before start never counts", () => expect(classifyForSprint(iv("2026-01-10T00:00:00.000Z", "2026-01-20T00:00:00.000Z"), start, end)).toMatchObject({ committed: false, removedBeforeComplete: false }));
});

describe("deliveryState", () => {
  it.each([
    [{ statusCategory: "Done", resolution: "Done" }, "delivered"],
    [{ statusCategory: "done", resolution: "Fixed" }, "delivered"],
    [{ statusCategory: "Done", resolution: "Won’t Do" }, "cancelled"],
    [{ statusCategory: "Done", resolution: "Duplicate" }, "cancelled"],
    [{ statusCategory: "Done", resolution: null }, "ambiguous"],
    [{ statusCategory: "In Progress", resolution: "Done" }, "not_done"],
    [{ statusCategory: null, resolution: null }, "not_done"],
  ])("%j -> %s", (input, want) => expect(deliveryState(input)).toBe(want));
});
