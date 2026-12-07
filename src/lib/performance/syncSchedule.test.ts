import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  formatCadence,
  jiraSyncDue,
  type JiraSyncScheduleConfig,
} from "@/lib/performance/syncSchedule";
import { SETTING_DEFAULTS } from "@/lib/settings";

describe("scheduler wiring", () => {
  it("the cron route posts the project-status digest when due, not only KPI", () => {
    const route = readFileSync("src/app/api/cron/sync/route.ts", "utf8");
    expect(route).toContain("runScheduledProjectDigestIfDue");
  });

  it("the local ticker posts the project-status digest when due", () => {
    const scheduler = readFileSync("src/lib/performance/scheduler.ts", "utf8");
    expect(scheduler).toContain("runScheduledProjectDigestIfDue");
  });

  it("the default digest and sync hours are 08:00 Jakarta", () => {
    expect(SETTING_DEFAULTS["performance.digest.hour"]).toBe(8);
    expect(SETTING_DEFAULTS["performance.digest.project.hour"]).toBe(8);
    expect(SETTING_DEFAULTS["performance.auto_sync_hour"]).toBe(8);
  });
});

describe("formatCadence", () => {
  it("renders the shapes the settings card shows", () => {
    expect(formatCadence(0)).toBe("off");
    expect(formatCadence(15)).toBe("15 min");
    expect(formatCadence(30)).toBe("30 min");
    expect(formatCadence(60)).toBe("hourly");
    expect(formatCadence(120)).toBe("2 hours");
    expect(formatCadence(1440)).toBe("daily");
    expect(formatCadence(90)).toBe("90 min");
  });
});

describe("jiraSyncDue", () => {
  const base: JiraSyncScheduleConfig = {
    enabled: true,
    frequency: "daily",
    weekdays: [1, 2, 3, 4, 5],
    customDays: 3,
    hour: 8,
  };
  // A Tuesday, 08:xx WIB (01:xx UTC).
  const tuesday0801Wib = new Date("2026-08-25T01:01:00.000Z");

  it("is never due when disabled, regardless of everything else", () => {
    expect(jiraSyncDue(tuesday0801Wib, { ...base, enabled: false }, null)).toEqual({
      due: false,
      reason: "disabled",
    });
  });

  it("daily: due on every trigger once enabled, no prior sync", () => {
    expect(jiraSyncDue(tuesday0801Wib, base, null)).toEqual({ due: true });
  });

  it("daily: not due again the same Jakarta calendar day", () => {
    const lastSyncAt = "2026-08-25T00:30:00.000Z"; // same WIB day (07:30 WIB)
    expect(jiraSyncDue(tuesday0801Wib, base, lastSyncAt)).toEqual({
      due: false,
      reason: "already_synced_today",
    });
  });

  it("daily: due again the next Jakarta calendar day", () => {
    const lastSyncAt = "2026-08-23T20:00:00.000Z"; // 2026-08-24 03:00 WIB — the day before
    expect(jiraSyncDue(tuesday0801Wib, base, lastSyncAt)).toEqual({ due: true });
  });

  it("weekly: not due on a day outside the selected weekdays", () => {
    // Tuesday = weekday 2; select only Mon/Wed/Fri.
    const cfg: JiraSyncScheduleConfig = { ...base, frequency: "weekly", weekdays: [1, 3, 5] };
    expect(jiraSyncDue(tuesday0801Wib, cfg, null)).toEqual({ due: false, reason: "wrong_day" });
  });

  it("weekly: due on a selected weekday", () => {
    const cfg: JiraSyncScheduleConfig = { ...base, frequency: "weekly", weekdays: [1, 2, 3, 4, 5] };
    expect(jiraSyncDue(tuesday0801Wib, cfg, null)).toEqual({ due: true });
  });

  it("weekly: not due twice on the same selected day", () => {
    const cfg: JiraSyncScheduleConfig = { ...base, frequency: "weekly", weekdays: [1, 2, 3, 4, 5] };
    const lastSyncAt = "2026-08-25T00:30:00.000Z"; // same WIB day
    expect(jiraSyncDue(tuesday0801Wib, cfg, lastSyncAt)).toEqual({
      due: false,
      reason: "already_synced_today",
    });
  });

  it("monthly: not due before 30 days have elapsed", () => {
    const cfg: JiraSyncScheduleConfig = { ...base, frequency: "monthly" };
    const lastSyncAt = new Date(tuesday0801Wib.getTime() - 10 * 86_400_000).toISOString();
    expect(jiraSyncDue(tuesday0801Wib, cfg, lastSyncAt)).toEqual({ due: false, reason: "too_soon" });
  });

  it("monthly: due once 30+ days have elapsed", () => {
    const cfg: JiraSyncScheduleConfig = { ...base, frequency: "monthly" };
    const lastSyncAt = new Date(tuesday0801Wib.getTime() - 31 * 86_400_000).toISOString();
    expect(jiraSyncDue(tuesday0801Wib, cfg, lastSyncAt)).toEqual({ due: true });
  });

  it("custom: not due before customDays have elapsed", () => {
    const cfg: JiraSyncScheduleConfig = { ...base, frequency: "custom", customDays: 5 };
    const lastSyncAt = new Date(tuesday0801Wib.getTime() - 3 * 86_400_000).toISOString();
    expect(jiraSyncDue(tuesday0801Wib, cfg, lastSyncAt)).toEqual({ due: false, reason: "too_soon" });
  });

  it("custom: due once customDays have elapsed", () => {
    const cfg: JiraSyncScheduleConfig = { ...base, frequency: "custom", customDays: 5 };
    const lastSyncAt = new Date(tuesday0801Wib.getTime() - 5 * 86_400_000 - 60_000).toISOString();
    expect(jiraSyncDue(tuesday0801Wib, cfg, lastSyncAt)).toEqual({ due: true });
  });

  it("custom: never synced yet is always due", () => {
    const cfg: JiraSyncScheduleConfig = { ...base, frequency: "custom", customDays: 30 };
    expect(jiraSyncDue(tuesday0801Wib, cfg, null)).toEqual({ due: true });
  });

  it("a configured hour that is not the current hour blocks the sync", () => {
    expect(jiraSyncDue(tuesday0801Wib, { ...base, hour: 14 }, null)).toEqual({
      due: false,
      reason: "wrong_hour",
    });
  });

  it("the matching hour is due", () => {
    expect(jiraSyncDue(tuesday0801Wib, { ...base, hour: 8 }, null)).toEqual({ due: true });
  });
});
