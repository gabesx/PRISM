import { describe, expect, it } from "vitest";
import { adjustmentPayload, adjustmentProblems, cellLabel, classifyCell, endRecordPayload, failureMessage, intensityBucket, membershipPayload, membershipProblems, schedulePayload, scheduleProblems, type AdjustmentForm, type HeatCell } from "./shared";

const adj = (o: Partial<AdjustmentForm> = {}): AdjustmentForm => ({ kind: "override", start: "2026-03-09", end: "2026-03-13", hours: "10", basis: "total", label: "", squad: "", project: "", why: "Onboarding week, reduced hours", ...o });
const cell = (o: Partial<HeatCell> = {}): HeatCell => ({ status: "known", availableDays: 5, deliveryHours: 40, holidayDays: 0, leaveDays: 0, unknownDays: 0, ...o });

describe("membership form", () => {
  const f = { squad: "Alpha", pct: "50", from: "2026-03-09", to: "" };
  it("accepts a valid form and builds the payload", () => {
    expect(membershipProblems(f)).toEqual([]);
    expect(membershipPayload(7, { ...f, squad: " Alpha ", to: "2026-04-01" })).toEqual({ type: "membership", jiraUserId: 7, squad: "Alpha", allocationPct: 50, validFrom: "2026-03-09", validTo: "2026-04-01", closeOpen: true });
    expect(membershipPayload(7, f).validTo).toBeNull();
  });
  it.each(["0", "101", "12.5", "", "abc"])("rejects a share of %j", (pct) => expect(membershipProblems({ ...f, pct })).toHaveLength(1));
  it("accepts the 1 and 100 boundaries", () => { expect(membershipProblems({ ...f, pct: "1" })).toEqual([]); expect(membershipProblems({ ...f, pct: "100" })).toEqual([]); });
  it("rejects an end before the start, accepts the same day", () => {
    expect(membershipProblems({ ...f, to: "2026-03-08" })).toEqual(["The end date is before the start date."]);
    expect(membershipProblems({ ...f, to: "2026-03-09" })).toEqual([]);
  });
  it("needs a squad and a start", () => expect(membershipProblems({ ...f, squad: "  ", from: "" })).toHaveLength(2));
});

describe("schedule form", () => {
  const f = { hours: "8", days: [5, 1, 3], region: "", from: "2026-03-09" };
  it("validates and sorts days", () => {
    expect(scheduleProblems(f)).toEqual([]);
    expect(schedulePayload(3, { ...f, region: " ID " })).toMatchObject({ type: "schedule", jiraUserId: 3, hoursPerDay: 8, workDays: [1, 3, 5], holidayRegion: "ID", closeOpen: true });
  });
  it.each(["0", "24.5", "", "x"])("rejects %j hours", (hours) => expect(scheduleProblems({ ...f, hours })).toHaveLength(1));
  it("rejects no days and a bad region", () => {
    expect(scheduleProblems({ ...f, days: [] })).toHaveLength(1);
    expect(scheduleProblems({ ...f, region: "1234" })).toHaveLength(1);
  });
});

describe("adjustment form: override", () => {
  it("requires a justification of at least 10 characters (trimmed)", () => {
    expect(adjustmentProblems(adj({ why: "short" }))[0]).toMatch(/at least 10 characters \(5 more needed\)/);
    expect(adjustmentProblems(adj({ why: "   123456789   " }))).toHaveLength(1);
    expect(adjustmentProblems(adj({ why: "1234567890" }))).toEqual([]);
  });
  it("does not require one for other kinds", () => expect(adjustmentProblems(adj({ kind: "planned", why: "" }))).toEqual([]));
  it("caps the justification at 500", () => expect(adjustmentProblems(adj({ why: "x".repeat(501) }))).toHaveLength(1));
  it("orders the date range", () => {
    expect(adjustmentProblems(adj({ end: "2026-03-08" }))).toEqual(["The end date is before the start date."]);
    expect(adjustmentProblems(adj({ end: "2026-03-09" }))).toEqual([]);
  });
  it("accepts 0 hours (explicitly zero) but not blank or negative", () => {
    expect(adjustmentProblems(adj({ hours: "0" }))).toEqual([]);
    expect(adjustmentProblems(adj({ hours: "" }))).toHaveLength(1);
    expect(adjustmentProblems(adj({ hours: "-1" }))).toHaveLength(1);
  });
  it("caps per-day non-delivery at 24", () => {
    expect(adjustmentProblems(adj({ kind: "non_delivery", basis: "per_day", hours: "25" }))).toHaveLength(1);
    expect(adjustmentProblems(adj({ kind: "non_delivery", basis: "total", hours: "25" }))).toEqual([]);
  });
  it("validates the project key", () => expect(adjustmentProblems(adj({ kind: "planned", project: "1bad" }))).toHaveLength(1));
  it("builds the override payload with the trimmed justification", () => {
    expect(adjustmentPayload(4, adj({ why: "  Onboarding week, reduced hours  ", label: "ignored?", squad: "A", project: "ABC" }))).toEqual({
      type: "adjustment", jiraUserId: 4, kind: "override", startDate: "2026-03-09", endDate: "2026-03-13", hours: 10, basis: "total", label: "ignored?", squad: null, projectKey: null, justification: "Onboarding week, reduced hours",
    });
  });
  it("builds planned and non-delivery payloads without a justification", () => {
    expect(adjustmentPayload(4, adj({ kind: "planned", squad: " B ", project: "ABC", why: "" }))).toMatchObject({ kind: "planned", squad: "B", projectKey: "ABC", justification: null, basis: "total" });
    expect(adjustmentPayload(4, adj({ kind: "non_delivery", basis: "per_day", hours: "2" }))).toMatchObject({ basis: "per_day", hours: 2, justification: null, squad: null });
  });
});

describe("optimistic concurrency", () => {
  it("ends a record carrying the version the user saw", () => {
    expect(endRecordPayload("schedule", { id: 9, version: 3 }, "2026-04-30")).toEqual({ type: "schedule", id: 9, version: 3, patch: { validTo: "2026-04-30" } });
    expect(endRecordPayload("membership", { id: 2, version: 1 }, "2026-04-30").type).toBe("membership");
  });
  it("keeps the server message verbatim; a 409 adds that the list was refreshed", () => {
    expect(failureMessage({ status: 422, message: "Bad." })).toBe("Bad.");
    const m = failureMessage({ status: 409, message: "This record was changed by someone else. Reload it and try again." });
    expect(m).toMatch(/^This record was changed by someone else\. Reload it and try again\./);
    expect(m).toMatch(/refreshed/);
  });
});

describe("heatmap cell classification", () => {
  it("keeps Unknown distinct from zero", () => {
    expect(classifyCell(cell({ status: "unknown", availableDays: 0, deliveryHours: 0, unknownDays: 5 }))).toBe("unknown");
    expect(classifyCell(cell({ availableDays: 0, deliveryHours: 0 }))).toBe("zero");
    expect(classifyCell(cell({ status: "not_member", availableDays: 0 }))).toBe("not_member");
    expect(classifyCell(cell({ status: "partial", availableDays: 2, unknownDays: 3 }))).toBe("partial");
    expect(classifyCell(cell({ status: "partial", availableDays: 0, unknownDays: 3 }))).toBe("partial");
    expect(classifyCell(cell())).toBe("value");
  });
  it("buckets intensity relative to the maximum", () => {
    expect([0, 1, 2, 3, 4, 5].map((v) => intensityBucket(v, 5))).toEqual([0, 1, 2, 3, 4, 4]);
    expect(intensityBucket(3, 0)).toBe(0);
    expect(intensityBucket(Number.NaN, 5)).toBe(0);
  });
  it("describes cells in words, including holidays and leave", () => {
    expect(cellLabel("Ana", "09 Mar 2026", cell({ status: "unknown", availableDays: 0, deliveryHours: 0 }))).toMatch(/Unknown.*not zero/);
    expect(cellLabel("Ana", "09 Mar 2026", cell({ availableDays: 0, deliveryHours: 0 }))).toMatch(/0 available days/);
    expect(cellLabel("Ana", "09 Mar 2026", cell({ availableDays: 3, holidayDays: 1, leaveDays: 2, deliveryHours: 24 }))).toMatch(/1 holiday day, 2 leave days/);
  });
});
