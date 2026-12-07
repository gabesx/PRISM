/**
 * Auto-sync scheduling.
 *
 * Self-hosted, two things wake the app: the in-process ticker (every LOCAL_TICK_MINUTES) and the hourly `cron` container
 * calling /api/cron/sync (docker/docker-compose.yml). Both ask the same question, `jiraSyncDue()` below, which reads the
 * `performance.auto_sync_*` settings (enabled, frequency, weekdays, custom_days, hour). The configured hour is always
 * enforced against the Jakarta wall clock.
 */

/** How often the in-process ticker fires, in minutes. */
export const LOCAL_TICK_MINUTES = 1;

/** Human-readable interval — "30 min", "2 hours", "daily". */
export function formatCadence(minutes: number): string {
  if (minutes <= 0) return "off";
  if (minutes < 60) return `${minutes} min`;
  if (minutes === 1440) return "daily";
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return hours === 1 ? "hourly" : `${hours} hours`;
  }
  return `${minutes} min`;
}

import { hourJakarta, localDateStr, weekdayJakarta } from "./dates";

const DAY_MS = 86_400_000;

export type JiraSyncFrequency = "daily" | "weekly" | "monthly" | "custom";

export type JiraSyncScheduleConfig = {
  enabled: boolean;
  frequency: JiraSyncFrequency;
  /** 1=Mon..7=Sun (ISO weekday), used when frequency === "weekly". */
  weekdays: number[];
  /** Used when frequency === "custom". */
  customDays: number;
  /** 0-23, Jakarta wall clock. */
  hour: number;
};

export type JiraSyncDueReason =
  | "disabled"
  | "wrong_hour"
  | "wrong_day"
  | "too_soon"
  | "already_synced_today";

export type JiraSyncDueResult = { due: true } | { due: false; reason: JiraSyncDueReason };

/** Whether the Jira sync should run on this tick. The configured Jakarta hour must match the current hour. */
export function jiraSyncDue(
  now: Date,
  cfg: JiraSyncScheduleConfig,
  lastSyncAt: string | null
): JiraSyncDueResult {
  if (!cfg.enabled) return { due: false, reason: "disabled" };
  if (hourJakarta(now) !== cfg.hour) {
    return { due: false, reason: "wrong_hour" };
  }

  const lastMs = lastSyncAt ? new Date(lastSyncAt).getTime() : null;
  const daysSinceLast = lastMs === null ? Infinity : (now.getTime() - lastMs) / DAY_MS;
  const syncedToday = lastMs !== null && localDateStr(new Date(lastMs)) === localDateStr(now);

  if (cfg.frequency === "daily") {
    if (syncedToday) return { due: false, reason: "already_synced_today" };
    return { due: true };
  }
  if (cfg.frequency === "weekly") {
    if (!cfg.weekdays.includes(weekdayJakarta(now))) return { due: false, reason: "wrong_day" };
    if (syncedToday) return { due: false, reason: "already_synced_today" };
    return { due: true };
  }
  if (cfg.frequency === "monthly") {
    if (daysSinceLast < 30) return { due: false, reason: "too_soon" };
    return { due: true };
  }
  // custom
  if (daysSinceLast < Math.max(1, cfg.customDays)) return { due: false, reason: "too_soon" };
  return { due: true };
}
