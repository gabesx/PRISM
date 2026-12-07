import { describe, expect, it } from "vitest";
import { scmIntervalMs, scmSyncIsDue, scmSyncWindow } from "@/lib/scm/scheduler";

const DAY = 86_400_000;
const NOW = new Date("2026-08-01T00:00:00Z").getTime();

describe("scmIntervalMs", () => {
  it("maps frequency to an interval; off is 0", () => {
    expect(scmIntervalMs("off")).toBe(0);
    expect(scmIntervalMs("weekly")).toBe(7 * DAY);
    expect(scmIntervalMs("monthly")).toBe(30 * DAY);
  });
});

describe("scmSyncIsDue", () => {
  it("is never due when off", () => {
    expect(scmSyncIsDue("off", null, NOW)).toBe(false);
    expect(scmSyncIsDue("off", new Date(NOW - 100 * DAY).toISOString(), NOW)).toBe(false);
  });

  it("is due when never synced", () => {
    expect(scmSyncIsDue("weekly", null, NOW)).toBe(true);
    expect(scmSyncIsDue("weekly", "", NOW)).toBe(true);
  });

  it("respects the interval since last sync", () => {
    const sixDaysAgo = new Date(NOW - 6 * DAY).toISOString();
    const eightDaysAgo = new Date(NOW - 8 * DAY).toISOString();
    expect(scmSyncIsDue("weekly", sixDaysAgo, NOW)).toBe(false);
    expect(scmSyncIsDue("weekly", eightDaysAgo, NOW)).toBe(true);
    expect(scmSyncIsDue("monthly", eightDaysAgo, NOW)).toBe(false);
    expect(scmSyncIsDue("monthly", new Date(NOW - 31 * DAY).toISOString(), NOW)).toBe(true);
  });
});

describe("scmSyncWindow", () => {
  it("starts a couple days before the last sync (overlap)", () => {
    const last = new Date(NOW - 5 * DAY).toISOString();
    const { startIso, endIso } = scmSyncWindow(last, NOW);
    expect(new Date(startIso).getTime()).toBe(NOW - 7 * DAY); // 5 + 2 overlap
    expect(new Date(endIso).getTime()).toBe(NOW);
  });

  it("floors a stale/never last-sync at the max lookback", () => {
    expect(new Date(scmSyncWindow(null, NOW).startIso).getTime()).toBe(NOW - 45 * DAY);
    // last sync 100d ago → clamped to the 45d cap, not 102d
    const stale = new Date(NOW - 100 * DAY).toISOString();
    expect(new Date(scmSyncWindow(stale, NOW).startIso).getTime()).toBe(NOW - 45 * DAY);
  });
});
