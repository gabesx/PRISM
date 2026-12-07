import { MAX_ROWS_PER_SECTION, type SectionRow, type SectionRows } from "./workloadAnalysis";

/**
 * Turns a Google Calendar iCal feed into Workload Analysis rows.
 *
 * Only recurring, timed events count: how often an event repeats picks the
 * section, its length is the Hour (per occurrence, scaled so the sheet's
 * "sum × frequency" formulas come out right), its title is the description.
 * One-offs, all-day events and cancelled ones are skipped and counted.
 */

export type CalendarImportStats = {
  events: number;
  imported: number;
  skippedOneOff: number;
  skippedAllDay: number;
  skippedCancelled: number;
  skippedUnsupported: number;
  skippedOutsideYear: number;
  /** A single occurrence longer than MAX_EVENT_HOURS: on-call weeks, travel, leave — not a meeting. */
  skippedTooLong: number;
  /** Events the calendar's owner declined — an invitation they are not attending. */
  skippedDeclined: number;
  /** Events folded into the section's "Other recurring events" row to stay within the row limit. */
  combined: number;
};

export type CalendarImport = { sections: SectionRows; stats: CalendarImportStats };

type Prop = { params: Record<string, string>; value: string };

const WEEKDAYS = ["MO", "TU", "WE", "TH", "FR"];
const DAY_NAMES: Record<string, string> = { MO: "Mon", TU: "Tue", WE: "Wed", TH: "Thu", FR: "Fri", SA: "Sat", SU: "Sun" };

function unfold(text: string): string[] {
  return text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
}

function unescapeText(v: string): string {
  return v.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1").trim();
}

function parseLine(line: string): { name: string; prop: Prop } | null {
  const colon = line.indexOf(":");
  if (colon < 1) return null;
  const [name, ...rawParams] = line.slice(0, colon).split(";");
  const params: Record<string, string> = {};
  for (const p of rawParams) {
    const eq = p.indexOf("=");
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1);
  }
  return { name: name.toUpperCase(), prop: { params, value: line.slice(colon + 1) } };
}

/** Wall-clock ms for "20260105T090000[Z]"; null for all-day (date only) or junk. */
function parseDateTime(prop: Prop | undefined): { ms: number; allDay: boolean } | null {
  if (!prop) return null;
  const v = prop.value.trim();
  if (prop.params.VALUE === "DATE" || /^\d{8}$/.test(v)) {
    return /^\d{8}$/.test(v) ? { ms: Date.UTC(+v.slice(0, 4), +v.slice(4, 6) - 1, +v.slice(6, 8)), allDay: true } : null;
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/.exec(v);
  if (!m) return null;
  return { ms: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]), allDay: false };
}

function parseDurationMs(v: string): number | null {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m) return null;
  const [, w, d, h, mi, s] = m.map((x) => (x === undefined ? 0 : Number(x)));
  return (((w * 7 + d) * 24 + h) * 60 + mi) * 60_000 + s * 1000;
}

function parseRrule(value: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of value.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0) out[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).toUpperCase();
  }
  return out;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

type Classified = { section: string; hours: number; remark: string } | null;

/** Section + hours for one recurring event; null when the pattern isn't one of the sheet's. */
export function classifyRecurrence(rule: Record<string, string>, durationHours: number): Classified {
  const freq = rule.FREQ;
  const interval = Math.max(1, Number(rule.INTERVAL ?? 1) || 1);
  const byDay = (rule.BYDAY ?? "").split(",").map((d) => d.replace(/^[-+]?\d+/, "")).filter(Boolean);
  const days = [...new Set(byDay)];

  if (freq === "DAILY") {
    if (interval !== 1) return null;
    return { section: "daily", hours: durationHours, remark: "Daily" };
  }
  if (freq === "WEEKLY") {
    const isWeekdays = interval === 1 && days.length === 5 && WEEKDAYS.every((d) => days.includes(d));
    if (isWeekdays) return { section: "daily", hours: durationHours, remark: "Weekdays" };
    const perWeek = Math.max(1, days.length);
    const label = days.length ? days.map((d) => DAY_NAMES[d] ?? d).join(", ") : "";
    return {
      section: "weekly",
      hours: durationHours * (perWeek / interval),
      remark: `${interval > 1 ? `Every ${interval} weeks` : "Weekly"}${label ? ` ${label}` : ""}`,
    };
  }
  if (freq === "MONTHLY") {
    const perMonthDay = (rule.BYMONTHDAY ?? "").split(",").filter(Boolean).length;
    const perOccurrence = Math.max(1, interval === 1 ? perMonthDay || days.length : 1);
    const section = { 1: "monthly", 3: "quarter", 6: "semester", 12: "year" }[interval];
    if (!section) return null;
    return {
      section,
      hours: durationHours * perOccurrence,
      remark: interval === 1 ? "Monthly" : `Every ${interval} months`,
    };
  }
  if (freq === "YEARLY") {
    return interval === 1 ? { section: "year", hours: durationHours, remark: "Yearly" } : null;
  }
  return null;
}

type Series = { row: SectionRow; from: number; to: number };

/** Longer than this for one occurrence is not a meeting (an on-call week, travel, leave). */
export const MAX_EVENT_HOURS = 12;

/**
 * The most hours that were ever running at once among series of the same
 * meeting. Google makes a new series every time a recurring meeting is edited
 * "from here on", so one stand-up often appears as a chain of series that never
 * overlap (take the biggest, not the total) — while two genuinely concurrent
 * ones of the same name do add up.
 */
function peakHours(series: Series[]): number {
  const points = series.flatMap((s) => [
    { at: s.from, delta: s.row.hour ?? 0 },
    { at: s.to, delta: -(s.row.hour ?? 0) },
  ]);
  // at the same instant, a series ending frees its hours before the next one starts
  points.sort((a, b) => a.at - b.at || a.delta - b.delta);
  let running = 0;
  let peak = 0;
  for (const p of points) {
    running += p.delta;
    peak = Math.max(peak, running);
  }
  return round2(peak);
}

/**
 * Merge series of the same meeting (same title and repeat), biggest first, and
 * keep the section within the form's row limit by folding the smallest into one
 * "Other" row — so the section's hours stay right instead of the tail vanishing.
 */
function fitToRowLimit(series: Series[], stats: CalendarImportStats): SectionRow[] {
  const groups = new Map<string, Series[]>();
  for (const s of series) {
    const key = `${s.row.text}\u0000${s.row.remark}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(s);
  }
  const merged: SectionRow[] = [...groups.values()].map((g) => ({ ...g[0].row, hour: peakHours(g) }));
  const sorted = merged.sort((a, b) => (b.hour ?? 0) - (a.hour ?? 0) || a.text.localeCompare(b.text));
  if (sorted.length <= MAX_ROWS_PER_SECTION) return sorted;
  const keep = sorted.slice(0, MAX_ROWS_PER_SECTION - 1);
  const rest = sorted.slice(MAX_ROWS_PER_SECTION - 1);
  stats.combined += rest.length;
  keep.push({
    text: `Other recurring events (${rest.length})`,
    hour: round2(rest.reduce((n, r) => n + (r.hour ?? 0), 0)),
    remark: "Combined",
    source: "calendar",
  });
  return keep;
}

const DAY_MS = 86_400_000;

/** When a COUNT-limited series ends, roughly — enough to tell it finished before a year began. */
export function seriesEndMs(startMs: number, rule: Record<string, string>): number | null {
  const count = Number(rule.COUNT);
  if (!Number.isInteger(count) || count < 1) return null;
  const interval = Math.max(1, Number(rule.INTERVAL ?? 1) || 1);
  const perPeriod = rule.FREQ === "WEEKLY" ? Math.max(1, new Set((rule.BYDAY ?? "").split(",").filter(Boolean)).size) : 1;
  const periods = Math.ceil(count / perPeriod) - 1;
  switch (rule.FREQ) {
    case "DAILY":
      return startMs + periods * interval * DAY_MS;
    case "WEEKLY":
      return startMs + periods * interval * 7 * DAY_MS + 6 * DAY_MS; // the last week's later days
    case "MONTHLY":
      return startMs + periods * interval * 31 * DAY_MS;
    case "YEARLY":
      return startMs + periods * interval * 366 * DAY_MS;
    default:
      return null;
  }
}

export function parseCalendarToSectionRows(ics: string, year: number): CalendarImport {
  const stats: CalendarImportStats = {
    events: 0,
    imported: 0,
    skippedOneOff: 0,
    skippedAllDay: 0,
    skippedCancelled: 0,
    skippedUnsupported: 0,
    skippedOutsideYear: 0,
    skippedTooLong: 0,
    skippedDeclined: 0,
    combined: 0,
  };
  const found: Record<string, Series[]> = {};
  const yearStart = Date.UTC(year, 0, 1);
  const yearEnd = Date.UTC(year, 11, 31, 23, 59, 59);

  let current: Record<string, Prop> | null = null;
  let attendees: Prop[] = [];
  let owner = ""; // the calendar's own address, from its X-WR-CALNAME
  for (const line of unfold(ics)) {
    if (line === "BEGIN:VEVENT") {
      current = {};
      attendees = [];
      continue;
    }
    if (!current && line.toUpperCase().startsWith("X-WR-CALNAME:")) {
      const v = line.slice("X-WR-CALNAME:".length).trim().toLowerCase();
      if (v.includes("@")) owner = v;
      continue;
    }
    if (line === "END:VEVENT" && current) {
      const props = current;
      current = null;
      // An override of one occurrence of a series is not its own event.
      if (props["RECURRENCE-ID"]) continue;
      stats.events += 1;

      if (props.STATUS?.value.trim().toUpperCase() === "CANCELLED") {
        stats.skippedCancelled += 1;
        continue;
      }
      // An invitation the owner declined is not time they spend.
      if (owner && attendees.some((a) => a.params.PARTSTAT?.toUpperCase() === "DECLINED" && a.value.toLowerCase().includes(owner))) {
        stats.skippedDeclined += 1;
        continue;
      }
      const start = parseDateTime(props.DTSTART);
      if (!start) continue;
      if (start.allDay) {
        stats.skippedAllDay += 1;
        continue;
      }
      if (!props.RRULE) {
        stats.skippedOneOff += 1;
        continue;
      }
      const rule = parseRrule(props.RRULE.value);
      const until = rule.UNTIL ? parseDateTime({ params: {}, value: rule.UNTIL.length === 8 ? rule.UNTIL : rule.UNTIL }) : null;
      const countEnd = seriesEndMs(start.ms, rule);
      if (start.ms > yearEnd || (until && until.ms < yearStart) || (countEnd !== null && countEnd < yearStart)) {
        stats.skippedOutsideYear += 1;
        continue;
      }
      const end = parseDateTime(props.DTEND);
      const durationMs = end && !end.allDay ? end.ms - start.ms : props.DURATION ? parseDurationMs(props.DURATION.value) : null;
      if (durationMs == null || durationMs <= 0) {
        stats.skippedUnsupported += 1;
        continue;
      }
      if (durationMs / 3_600_000 > MAX_EVENT_HOURS) {
        stats.skippedTooLong += 1;
        continue;
      }
      const classified = classifyRecurrence(rule, durationMs / 3_600_000);
      if (!classified) {
        stats.skippedUnsupported += 1;
        continue;
      }
      const list = (found[classified.section] ??= []);
      const row: SectionRow = {
        text: unescapeText(props.SUMMARY?.value ?? "") || "(no title)",
        hour: round2(classified.hours),
        remark: classified.remark,
        source: "calendar",
      };
      // When the series runs inside the year (an edited meeting is often a chain of series).
      list.push({
        row,
        from: Math.max(start.ms, yearStart),
        to: Math.min(Math.min(until?.ms ?? Infinity, countEnd ?? Infinity) + 1, yearEnd + 1),
      });
      stats.imported += 1;
      continue;
    }
    if (!current) continue;
    const parsed = parseLine(line);
    if (parsed?.name === "ATTENDEE") attendees.push(parsed.prop);
    else if (parsed && !(parsed.name in current)) current[parsed.name] = parsed.prop; // first wins
  }
  const sections: SectionRows = {};
  for (const [id, series] of Object.entries(found)) sections[id] = fitToRowLimit(series, stats);
  return { sections, stats };
}
