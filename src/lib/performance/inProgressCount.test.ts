import { describe, expect, it } from "vitest";
import { countInProgress } from "./inProgressCount";

const DAY = 86_400_000;
const Y0 = Date.UTC(2026, 0, 1);
const Y1 = Date.UTC(2027, 0, 1);
const period = [Y0, Y1] as const;
const spanAt = (day: number, days = 1): [number, number] => [Y0 + day * DAY, Y0 + (day + days) * DAY];

describe("countInProgress", () => {
  it("counts an issue with several In Progress stretches once", () => {
    const c = countInProgress([{ key: "A-1", inProgressSpans: [spanAt(10), spanAt(20), spanAt(30)], inProgressQuality: "calculated" }], period);
    expect(c).toEqual({ now: 0, hadTime: 1, unknownHistory: 0, issues: 1 });
  });

  it("current status and history are separate questions", () => {
    const c = countInProgress(
      [
        { key: "NOW-ONLY", inProgressNow: true, inProgressQuality: "verified_zero" },
        { key: "HISTORY-ONLY", inProgressSpans: [spanAt(5)], inProgressQuality: "calculated" },
        { key: "BOTH", inProgressNow: true, inProgressSpans: [spanAt(5, 400)], inProgressQuality: "active" },
        { key: "NEITHER", inProgressQuality: "verified_zero" },
      ],
      period
    );
    expect(c).toMatchObject({ now: 2, hadTime: 2, unknownHistory: 0, issues: 4 });
  });

  it("only an entry inside the period counts as had In Progress time", () => {
    const before = [Y0 - 5 * DAY, Y0 + DAY] as [number, number]; // entered the previous year, still going into this one
    const c = countInProgress(
      [
        { key: "PREV", inProgressSpans: [before], inProgressQuality: "calculated" },
        { key: "INSIDE", inProgressSpans: [spanAt(1)], inProgressQuality: "calculated" },
        { key: "AFTER", inProgressSpans: [[Y1 + DAY, Y1 + 2 * DAY]], inProgressQuality: "calculated" },
        { key: "EDGE-START", inProgressSpans: [[Y0, Y0 + DAY]], inProgressQuality: "calculated" }, // [start, end): the first instant is in
        { key: "EDGE-END", inProgressSpans: [[Y1, Y1 + DAY]], inProgressQuality: "calculated" }, // the end instant is out
      ],
      period
    );
    expect(c.hadTime).toBe(2);
    expect(countInProgress([{ key: "PREV", inProgressSpans: [before] }], null).hadTime).toBe(1); // no period: any entry
  });

  it("unknown history is reported, never counted as zero or as had time, and its current status still counts", () => {
    const c = countInProgress([{ key: "U-1", inProgressNow: true, inProgressQuality: "incomplete" }, { key: "U-2", inProgressQuality: "incomplete" }], period);
    expect(c).toEqual({ now: 1, hadTime: 0, unknownHistory: 2, issues: 2 });
  });

  it("deduplicates by issue key (merged accounts, repeated rows)", () => {
    const row = { key: "D-1", inProgressNow: true, inProgressSpans: [spanAt(3)], inProgressQuality: "active" as const };
    expect(countInProgress([row, { ...row }, { ...row, inProgressNow: false }], period)).toEqual({ now: 1, hadTime: 1, unknownHistory: 0, issues: 1 });
    // one record with known history makes the key known, even beside an incomplete duplicate
    expect(countInProgress([{ key: "D-2", inProgressQuality: "incomplete" }, { key: "D-2", inProgressQuality: "verified_zero" }], period).unknownHistory).toBe(0);
  });

  it("has no issues, no counts", () => {
    expect(countInProgress([], period)).toEqual({ now: 0, hadTime: 0, unknownHistory: 0, issues: 0 });
  });
});
