import { describe, expect, it } from "vitest";
import {
  daysInCurrentStatus,
  stuckWip,
  type PersonPageIssue,
} from "@/lib/performance/personPage";

const now = new Date("2026-08-17T12:00:00Z");

const issue = (over: Partial<PersonPageIssue>): PersonPageIssue => ({
  issue_key: "OPK-1",
  summary: "Something",
  status: "In Progress",
  workflow: "in_progress",
  days_in_status: null,
  ...over,
});

describe("daysInCurrentStatus", () => {
  it("measures from the last transition, not the first", () => {
    const log = [
      { from: null, to: "To Do", at: "2026-07-01T00:00:00Z" },
      { from: "To Do", to: "In Progress", at: "2026-08-07T12:00:00Z" },
    ];
    expect(daysInCurrentStatus(log, now)).toBe(10);
  });

  it("keeps one decimal so a half day is not rounded away", () => {
    const log = [{ from: "To Do", to: "In Progress", at: "2026-08-16T00:00:00Z" }];
    expect(daysInCurrentStatus(log, now)).toBe(1.5);
  });

  it("is null when the changelog gave nothing", () => {
    expect(daysInCurrentStatus([], now)).toBeNull();
    expect(daysInCurrentStatus(null, now)).toBeNull();
    expect(daysInCurrentStatus(undefined, now)).toBeNull();
  });

  it("is null when the entry carries no usable timestamp", () => {
    expect(daysInCurrentStatus([{ at: "nonsense" }], now)).toBeNull();
    expect(daysInCurrentStatus([{}], now)).toBeNull();
  });

  it("floors a future timestamp at zero rather than reporting negative days", () => {
    expect(daysInCurrentStatus([{ at: "2026-08-18T00:00:00Z" }], now)).toBe(0);
  });
});

describe("stuckWip", () => {
  const issues = [
    issue({ issue_key: "A-1", days_in_status: 12 }),
    issue({ issue_key: "A-2", days_in_status: 5 }),
    issue({ issue_key: "A-3", days_in_status: 4.9 }),
    issue({ issue_key: "A-4", days_in_status: null }),
    issue({ issue_key: "A-5", days_in_status: 40, workflow: "done" }),
    issue({ issue_key: "A-6", days_in_status: 40, workflow: "backlog" }),
  ];

  it("lists only in-progress work at or past the threshold, oldest first", () => {
    const out = stuckWip(issues, 5);
    expect(out.items.map((i) => i.issue_key)).toEqual(["A-1", "A-2"]);
    expect(out.threshold_days).toBe(5);
  });

  it("ignores done and backlog issues however old they are", () => {
    expect(stuckWip(issues, 5).items.map((i) => i.issue_key)).not.toContain("A-5");
    expect(stuckWip(issues, 5).items.map((i) => i.issue_key)).not.toContain("A-6");
  });

  it("counts the in-progress issues it could not age, instead of hiding them", () => {
    expect(stuckWip(issues, 5).unknown_age).toBe(1);
  });

  it("follows the threshold it is given", () => {
    expect(stuckWip(issues, 4).items).toHaveLength(3);
    expect(stuckWip(issues, 13).items).toHaveLength(0);
  });

  it("breaks ties on issue key so the order is stable", () => {
    const tied = [
      issue({ issue_key: "B-2", days_in_status: 7 }),
      issue({ issue_key: "B-1", days_in_status: 7 }),
    ];
    expect(stuckWip(tied, 5).items.map((i) => i.issue_key)).toEqual(["B-1", "B-2"]);
  });
});
