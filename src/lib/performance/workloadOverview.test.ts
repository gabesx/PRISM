import { describe, expect, it, vi } from "vitest";
import { buildOverviewRow, dateChecksFor, groupIssuesByAssignee, leaveAdjusted, resignStatus, signoffSummary } from "./workloadOverview";
import { defaultTemplate, emptyProfile } from "./workloadAnalysis";

// The sub totals divide by the months so far in the current year; pin the clock to a year after the forms' 2026 so those tests mean a full year.
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2027, 0, 15));

const issue = (over: Record<string, unknown> = {}) => ({
  issueKey: "AF-1", summary: "s", statusName: "In Progress", typeName: "Task", assigneeId: 1, excluded: false,
  parentKey: "E-1", parentSummary: "Epic", storyPoint: 12, estimatedStoryPoint: null, ...over,
});
const person = { id: 1, name: "Aziz", role: "QA Engineer" };
const base = { person, profile: emptyProfile(), acks: {}, sectionRows: {}, projectEntries: {}, issues: [issue()], template: defaultTemplate(), year: 2026 };

describe("groupIssuesByAssignee", () => {
  it("groups in one pass and skips unassigned issues", () => {
    const g = groupIssuesByAssignee([issue(), issue({ assigneeId: 2 }), issue({ assigneeId: 1 }), issue({ assigneeId: null })]);
    expect([...g.keys()].sort()).toEqual([1, 2]);
    expect(g.get(1)).toHaveLength(2);
  });
});

describe("buildOverviewRow", () => {
  it("totals the person's form the way their own page does", () => {
    // 12 SP at 1 h = 12 h; project is /12 per month => 1. Plus a typed daily 1 h x 22 = 22.
    const row = buildOverviewRow({ ...base, sectionRows: { daily: [{ text: "Standup", hour: 1, remark: "" }] } });
    expect(row.totalManHours).toBe(23);
    expect(row.manPower).toBe(0.13); // 23 / 176
    expect(row.hasData).toBe(true);
    expect(row.departemen).toBe("QA Engineer"); // the Jira role until a Departemen is saved
  });

  it("follows the year's story-point scale, a typed override, and standard items while employed", () => {
    const template = { ...defaultTemplate(), storyPointEras: [{ throughYear: 2024, hours: 5 }], standardItems: [{ id: "a", sectionId: "monthly", text: "1-on-1", hour: 1, remark: "" }] };
    expect(buildOverviewRow({ ...base, template, year: 2024 }).totalManHours).toBe(6); // 60 h / 12 = 5, + 1 standard
    expect(buildOverviewRow({ ...base, template, year: 2026 }).totalManHours).toBe(2); // 12 h / 12 = 1, + 1 standard
    const overridden = buildOverviewRow({ ...base, template, year: 2026, projectEntries: { Epic: { hour: 24, remark: "" } } });
    expect(overridden.totalManHours).toBe(3); // 24 / 12 = 2, + 1
  });

  it("ignores other people's issues and reports someone with nothing as no data", () => {
    const empty = buildOverviewRow({ ...base, issues: [issue({ assigneeId: 2 })] });
    expect(empty.totalManHours).toBe(0);
    expect(empty.hasData).toBe(false);
    expect(buildOverviewRow({ ...base, issues: [], profile: { ...emptyProfile(), jabatan: "SQS" } }).hasData).toBe(true);
  });

  it("flags whether the person was employed for any part of the year, and drops standard items when not", () => {
    const template = { ...defaultTemplate(), standardItems: [{ id: "a", sectionId: "monthly", text: "1-on-1", hour: 4, remark: "" }] };
    const late = buildOverviewRow({ ...base, issues: [], template, year: 2025, profile: { ...emptyProfile(), firstJoin: "2026-07-14" } });
    expect(late.employed).toBe(false);
    expect(late.totalManHours).toBe(0); // not yet employed: no standard items
    expect(buildOverviewRow({ ...base, issues: [], template, year: 2026, profile: { ...emptyProfile(), firstJoin: "2026-07-14" } })).toMatchObject({ employed: true, totalManHours: 4 });
    expect(buildOverviewRow({ ...base, year: 2026, profile: { ...emptyProfile(), resignDate: "2025-06-30" } }).employed).toBe(false);
  });

  it("summarises each signatory as signed, pending or no name", () => {
    const row = buildOverviewRow({
      ...base,
      profile: { ...emptyProfile(), creator: "Emile", verifier: "AI" },
      acks: { creator: { at: "2026-10-25T08:00:00.000Z", by: "Emile" } },
    });
    expect(row.signoffs).toEqual({ creator: "signed", verifier: "pending", approver: "no_name" });
    expect(signoffSummary(row.signoffs)).toEqual({ signed: 1, named: 2 });
  });
});

describe("resignStatus", () => {
  const now = new Date(2026, 9, 26);
  it("tells resigned, leaving and not set apart", () => {
    expect(resignStatus("", now)).toBeNull();
    expect(resignStatus("2026-03-31", now)).toBe("gone");
    expect(resignStatus("2026-10-26", now)).toBe("gone");
    expect(resignStatus("2026-12-31", now)).toBe("leaving");
  });
});

describe("dateChecksFor", () => {
  const today = "2026-10-26";
  const none = { firstJoin: "", resignDate: "" };
  it("flags a missing First Join, and a late first ticket as a likely mid-year start", () => {
    expect(dateChecksFor({ profile: none, issues: [], year: 2026, today })).toEqual([{ code: "no_first_join" }]);
    expect(dateChecksFor({ profile: none, issues: [{ createdDate: "2026-01-12" }], year: 2026, today })).toEqual([{ code: "no_first_join" }]);
    expect(dateChecksFor({ profile: none, issues: [{ createdDate: "2026-07-14" }, { createdDate: "2026-08-01" }], year: 2026, today })).toEqual([
      { code: "no_first_join" },
      { code: "likely_mid_year", detail: "2026-07-14" },
    ]);
  });
  it("flags a future First Join and work resolved before it, and nothing for a clean record", () => {
    expect(dateChecksFor({ profile: { firstJoin: "2026-12-01", resignDate: "" }, issues: [], year: 2026, today })).toEqual([{ code: "join_in_future", detail: "2026-12-01" }]);
    expect(dateChecksFor({ profile: { firstJoin: "2026-07-13", resignDate: "" }, issues: [{ resolutionDate: "2026-06-30" }], year: 2026, today })).toEqual([
      { code: "resolved_before_join", detail: "2026-06-30" },
    ]);
    expect(dateChecksFor({ profile: { firstJoin: "2026-07-13", resignDate: "" }, issues: [{ resolutionDate: "2026-08-02" }], year: 2026, today })).toEqual([]);
  });
});

describe("leaveAdjusted", () => {
  it("is the plain man power when there is no leave", () => {
    expect(leaveAdjusted({ totalManHours: 88, leaveDays: 0, months: 10, workHoursPerMonth: 176 })).toEqual({ availableHours: 176, manPowerAfterLeave: 0.5 });
  });
  it("takes average leave hours per month off the capacity", () => {
    // 10 leave days over 10 months = 1 day (8 h) a month: 168 h available.
    expect(leaveAdjusted({ totalManHours: 84, leaveDays: 10, months: 10, workHoursPerMonth: 176 })).toEqual({ availableHours: 168, manPowerAfterLeave: 0.5 });
  });
  it("never divides by zero", () => {
    expect(leaveAdjusted({ totalManHours: 10, leaveDays: 500, months: 1, workHoursPerMonth: 176 }).manPowerAfterLeave).toBe(0);
  });
});
