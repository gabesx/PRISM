import { describe, expect, it } from "vitest";
import { eventsFromHistories, extractFieldEvents, usableHistories } from "./historyEvents";
import type { ChangelogHistory } from "./sprintHistory";

const h = (id: string, created: string, items: Record<string, unknown>[]): ChangelogHistory => ({ id, created, items });
const IDS = { storyPoints: "customfield_10029", storyPointEstimate: "customfield_10016" };

describe("extractFieldEvents", () => {
  it("reads status and resolution by name, points from numeric from/to, ignoring unrelated fields", () => {
    const ev = extractFieldEvents(
      [
        h("10", "2026-01-02T00:00:00.000Z", [{ fieldId: "status", fromString: "To Do", toString: "In Progress" }, { fieldId: "assignee", toString: "x" }]),
        h("11", "2026-01-03T00:00:00.000Z", [{ fieldId: "customfield_10029", from: "3", to: "5" }, { fieldId: "customfield_10016", from: null, to: "5" }]),
        h("12", "2026-01-04T00:00:00.000Z", [{ fieldId: "resolution", fromString: null, toString: "Done" }, { fieldId: "status", fromString: "In Progress", toString: "Done" }]),
      ],
      IDS
    );
    expect(ev.map((e) => [e.historyId, e.itemIndex, e.fieldKey, e.from, e.to])).toEqual([
      ["10", 0, "status", "To Do", "In Progress"],
      ["11", 0, "story_points", "3", "5"],
      ["11", 1, "story_point_estimate", null, "5"],
      ["12", 0, "resolution", null, "Done"],
      ["12", 1, "status", "In Progress", "Done"],
    ]);
  });
  it("keeps the two point fields separate and ignores them when no field id is configured", () => {
    const hs = [h("1", "2026-01-02T00:00:00.000Z", [{ fieldId: "customfield_10029", from: "1", to: "2" }])];
    expect(extractFieldEvents(hs, {})).toEqual([]);
    expect(extractFieldEvents(hs, IDS)[0].fieldKey).toBe("story_points");
  });
  it("orders equal timestamps by numeric history id", () => {
    const t = "2026-01-02T00:00:00.000Z";
    const ev = extractFieldEvents([h("100", t, [{ fieldId: "status", toString: "B" }]), h("9", t, [{ fieldId: "status", toString: "A" }])]);
    expect(ev.map((e) => e.to)).toEqual(["A", "B"]);
  });
});

describe("usableHistories / eventsFromHistories", () => {
  it("counts histories it cannot key instead of storing them", () => {
    const hs = [h("abc", "2026-01-02T00:00:00.000Z", []), h("5", "garbage", []), h("6", "2026-01-02T00:00:00.000Z", [])];
    expect(usableHistories(hs)).toMatchObject({ skipped: 2 });
    expect(eventsFromHistories(hs).skippedHistories).toBe(2);
  });
  it("derives sprint and field events from the same histories", () => {
    const ev = eventsFromHistories([h("7", "2026-01-02T00:00:00.000Z", [{ fieldId: "customfield_10020", field: "Sprint", from: "", to: "44" }, { fieldId: "status", toString: "Done" }])], IDS);
    expect(ev.sprint).toEqual([{ historyId: "7", at: "2026-01-02T00:00:00.000Z", sprintId: 44, action: "added" }]);
    expect(ev.fields).toHaveLength(1);
  });
});
