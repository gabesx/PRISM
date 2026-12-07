import { describe, expect, it } from "vitest";
import { quarterStartFor } from "./dates";

describe("quarterStartFor", () => {
  it.each([
    ["2026-01-01", "2026-01-01"],
    ["2026-03-31", "2026-01-01"],
    ["2026-04-01", "2026-04-01"],
    ["2026-06-30", "2026-04-01"],
    ["2026-07-01", "2026-07-01"],
    ["2026-09-30", "2026-07-01"],
    ["2026-10-01", "2026-10-01"],
    ["2026-11-15", "2026-10-01"],
    ["2026-12-31", "2026-10-01"],
    ["2027-01-01", "2027-01-01"],
  ])("%s starts in the quarter beginning %s", (date, start) => {
    expect(quarterStartFor(date)).toBe(start);
  });
});

import { afterEach, beforeEach, vi } from "vitest";
import { defaultStartDate } from "./dates";

describe("defaultStartDate follows the current quarter (Jakarta date)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each([
    ["2026-02-10T05:00:00Z", "2026-01-01"],
    ["2026-05-10T05:00:00Z", "2026-04-01"],
    ["2026-08-10T05:00:00Z", "2026-07-01"],
    ["2026-11-15T05:00:00Z", "2026-10-01"],
    // 17:30 UTC on Sep 30 is already Oct 1 in Jakarta (UTC+7): the quarter rolls over on the Jakarta date.
    ["2026-09-30T17:30:00Z", "2026-10-01"],
    ["2026-09-30T16:30:00Z", "2026-07-01"],
  ])("at %s the default start is %s", (now, start) => {
    vi.setSystemTime(new Date(now));
    expect(defaultStartDate()).toBe(start);
  });

  it("never falls back to the previous quarter on the first day of a quarter", () => {
    vi.setSystemTime(new Date("2027-01-01T03:00:00Z"));
    expect(defaultStartDate()).toBe("2027-01-01");
  });
});
