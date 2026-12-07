import { describe, expect, it } from "vitest";
import { classifyRecurrence, parseCalendarToSectionRows } from "./icalendar";

const event = (lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");
const cal = (...events: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...events, "END:VCALENDAR"].join("\r\n");
const timed = (start: string, end: string) => [`DTSTART;TZID=Asia/Jakarta:${start}`, `DTEND;TZID=Asia/Jakarta:${end}`];

describe("classifyRecurrence", () => {
  it("maps repeat patterns to the sheet's sections", () => {
    expect(classifyRecurrence({ FREQ: "DAILY" }, 1)).toMatchObject({ section: "daily", hours: 1 });
    expect(classifyRecurrence({ FREQ: "WEEKLY", BYDAY: "MO,TU,WE,TH,FR" }, 0.5)).toMatchObject({ section: "daily", hours: 0.5 });
    expect(classifyRecurrence({ FREQ: "MONTHLY" }, 2)).toMatchObject({ section: "monthly", hours: 2 });
    expect(classifyRecurrence({ FREQ: "MONTHLY", INTERVAL: "3" }, 4)).toMatchObject({ section: "quarter", hours: 4 });
    expect(classifyRecurrence({ FREQ: "MONTHLY", INTERVAL: "6" }, 4)).toMatchObject({ section: "semester" });
    expect(classifyRecurrence({ FREQ: "YEARLY" }, 8)).toMatchObject({ section: "year", hours: 8 });
  });

  it("scales weekly hours by days per week and interval", () => {
    expect(classifyRecurrence({ FREQ: "WEEKLY", BYDAY: "MO" }, 1)).toMatchObject({ section: "weekly", hours: 1 });
    expect(classifyRecurrence({ FREQ: "WEEKLY", BYDAY: "MO,WE" }, 1)).toMatchObject({ section: "weekly", hours: 2, remark: "Weekly Mon, Wed" });
    expect(classifyRecurrence({ FREQ: "WEEKLY", INTERVAL: "2", BYDAY: "TU" }, 2)).toMatchObject({ section: "weekly", hours: 1, remark: "Every 2 weeks Tue" });
    expect(classifyRecurrence({ FREQ: "WEEKLY" }, 1)).toMatchObject({ section: "weekly", hours: 1 });
  });

  it("returns null for patterns the sheet has no section for", () => {
    expect(classifyRecurrence({ FREQ: "DAILY", INTERVAL: "2" }, 1)).toBeNull();
    expect(classifyRecurrence({ FREQ: "MONTHLY", INTERVAL: "2" }, 1)).toBeNull();
    expect(classifyRecurrence({ FREQ: "YEARLY", INTERVAL: "2" }, 1)).toBeNull();
    expect(classifyRecurrence({ FREQ: "HOURLY" }, 1)).toBeNull();
  });
});

describe("parseCalendarToSectionRows", () => {
  it("fills sections from recurring timed events, hour = duration", () => {
    const ics = cal(
      event(["SUMMARY:Daily standup", ...timed("20260105T090000", "20260105T091500"), "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"]),
      event(["SUMMARY:Sprint planning", ...timed("20260106T100000", "20260106T120000"), "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU"]),
      event(["SUMMARY:Monthly review", ...timed("20260107T140000", "20260107T150000"), "RRULE:FREQ=MONTHLY;BYDAY=1WE"]),
      event(["SUMMARY:OKR check-in", ...timed("20260108T100000", "20260108T113000"), "RRULE:FREQ=MONTHLY;INTERVAL=3"]),
    );
    const { sections, stats } = parseCalendarToSectionRows(ics, 2026);
    expect(sections.daily).toEqual([{ text: "Daily standup", hour: 0.25, remark: "Weekdays", source: "calendar" }]);
    expect(sections.weekly).toEqual([{ text: "Sprint planning", hour: 1, remark: "Every 2 weeks Tue", source: "calendar" }]);
    expect(sections.monthly?.[0]).toMatchObject({ text: "Monthly review", hour: 1 });
    expect(sections.quarter?.[0]).toMatchObject({ text: "OKR check-in", hour: 1.5 });
    expect(stats).toMatchObject({ events: 4, imported: 4 });
  });

  it("skips and counts one-offs, all-day, cancelled, overrides, unsupported and out-of-year series", () => {
    const ics = cal(
      event(["SUMMARY:One-off", ...timed("20260105T090000", "20260105T100000")]),
      event(["SUMMARY:Holiday", "DTSTART;VALUE=DATE:20260105", "DTEND;VALUE=DATE:20260106", "RRULE:FREQ=YEARLY"]),
      event(["SUMMARY:Gone", "STATUS:CANCELLED", ...timed("20260105T090000", "20260105T100000"), "RRULE:FREQ=DAILY"]),
      event(["SUMMARY:Override", "RECURRENCE-ID:20260106T090000Z", ...timed("20260106T090000", "20260106T100000")]),
      event(["SUMMARY:Every other day", ...timed("20260105T090000", "20260105T100000"), "RRULE:FREQ=DAILY;INTERVAL=2"]),
      event(["SUMMARY:Ended", ...timed("20240105T090000", "20240105T100000"), "RRULE:FREQ=DAILY;UNTIL=20241231T000000Z"]),
      event(["SUMMARY:Starts later", ...timed("20270105T090000", "20270105T100000"), "RRULE:FREQ=DAILY"]),
    );
    const { sections, stats } = parseCalendarToSectionRows(ics, 2026);
    expect(sections).toEqual({});
    expect(stats).toMatchObject({
      events: 6, // the override line is not an event of its own
      imported: 0,
      skippedOneOff: 1,
      skippedAllDay: 1,
      skippedCancelled: 1,
      skippedUnsupported: 1,
      skippedOutsideYear: 2,
    });
  });

  it("handles folded lines, escapes, UTC times and DURATION", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "SUMMARY:Backlog grooming\\, with a very long",
      "  title that was folded",
      "DTSTART:20260105T020000Z",
      "DURATION:PT1H30M",
      "RRULE:FREQ=WEEKLY;BYDAY=FR",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const { sections } = parseCalendarToSectionRows(ics, 2026);
    expect(sections.weekly).toEqual([
      { text: "Backlog grooming, with a very long title that was folded", hour: 1.5, remark: "Weekly Fri", source: "calendar" },
    ]);
  });

  it("returns nothing for empty or non-calendar text", () => {
    expect(parseCalendarToSectionRows("", 2026).stats.events).toBe(0);
    expect(parseCalendarToSectionRows("<html>nope</html>", 2026).sections).toEqual({});
  });

  it("keeps a section within the row limit by folding the smallest events into one Other row, hours intact", () => {
    // 55 different daily events of 1 h .. 55 h-ish: distinct titles so none merge
    const many = Array.from({ length: 55 }, (_, i) =>
      event([`SUMMARY:Task ${String(i).padStart(2, "0")}`, ...timed("20260105T090000", `20260105T${String(10 + (i % 10)).padStart(2, "0")}0000`), "RRULE:FREQ=DAILY"])
    );
    const { sections, stats } = parseCalendarToSectionRows(cal(...many), 2026);
    expect(sections.daily).toHaveLength(50);
    const other = sections.daily.at(-1)!;
    expect(other.text).toBe("Other recurring events (6)");
    expect(other.remark).toBe("Combined");
    expect(stats.combined).toBe(6);
    const all = parseCalendarToSectionRows(cal(...many), 2026);
    const hours = all.sections.daily.reduce((n, r) => n + (r.hour ?? 0), 0);
    const expected = Array.from({ length: 55 }, (_, i) => 1 + (i % 10)).reduce((a, b) => a + b, 0);
    expect(Math.round(hours * 100) / 100).toBe(expected); // nothing lost to the cap
  });

  it("merges identical lines, so the same meeting listed twice is one row with both hours", () => {
    const twice = [0, 1].map(() => event(["SUMMARY:Team sync", ...timed("20260105T090000", "20260105T100000"), "RRULE:FREQ=WEEKLY;BYDAY=MO"]));
    const { sections } = parseCalendarToSectionRows(cal(...twice), 2026);
    expect(sections.weekly).toEqual([{ text: "Team sync", hour: 2, remark: "Weekly Mon", source: "calendar" }]);
  });

  it("treats a meeting edited 'from here on' (a chain of series that never overlap) as one meeting, not a sum", () => {
    const chain = [
      event(["SUMMARY:Daily standup", ...timed("20260105T090000", "20260105T093000"), "RRULE:FREQ=WEEKLY;UNTIL=20260331T020000Z;BYDAY=MO,TU,WE,TH,FR"]),
      event(["SUMMARY:Daily standup", ...timed("20260401T090000", "20260401T094500"), "RRULE:FREQ=WEEKLY;UNTIL=20260930T020000Z;BYDAY=MO,TU,WE,TH,FR"]),
      event(["SUMMARY:Daily standup", ...timed("20261001T090000", "20261001T100000"), "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"]),
    ];
    const { sections } = parseCalendarToSectionRows(cal(...chain), 2026);
    expect(sections.daily).toEqual([{ text: "Daily standup", hour: 1, remark: "Weekdays", source: "calendar" }]); // the longest, 1 h
  });

  it("adds up genuinely concurrent series with the same name", () => {
    const both = [
      event(["SUMMARY:Pairing", ...timed("20260105T090000", "20260105T100000"), "RRULE:FREQ=WEEKLY;UNTIL=20260630T020000Z;BYDAY=MO"]),
      event(["SUMMARY:Pairing", ...timed("20260301T140000", "20260301T153000"), "RRULE:FREQ=WEEKLY;BYDAY=MO"]),
    ];
    const { sections } = parseCalendarToSectionRows(cal(...both), 2026);
    expect(sections.weekly[0].hour).toBe(2.5); // 1 h + 1.5 h while both run (Mar - Jun)
  });

  it("only counts a series' hours while it runs inside the year", () => {
    const early = event(["SUMMARY:Ended in January", ...timed("20260105T090000", "20260105T100000"), "RRULE:FREQ=WEEKLY;UNTIL=20260131T020000Z;BYDAY=MO"]);
    const later = event(["SUMMARY:Starts in June", ...timed("20260601T090000", "20260601T100000"), "RRULE:FREQ=WEEKLY;BYDAY=MO"]);
    const { sections } = parseCalendarToSectionRows(cal(early, later), 2026);
    expect(sections.weekly.map((r) => r.text).sort()).toEqual(["Ended in January", "Starts in June"]);
  });

  it("skips a single occurrence longer than 12 hours (an on-call week is not a meeting) and says so", () => {
    const onCall = event(["SUMMARY:On-call", ...timed("20260105T100000", "20260112T100000"), "RRULE:FREQ=WEEKLY;INTERVAL=4;BYDAY=MO"]);
    const long = event(["SUMMARY:All-day workshop", ...timed("20260105T080000", "20260105T210000"), "RRULE:FREQ=MONTHLY"]);
    const ok = event(["SUMMARY:Workshop", ...timed("20260105T090000", "20260105T210000"), "RRULE:FREQ=MONTHLY"]);
    const { sections, stats } = parseCalendarToSectionRows(cal(onCall, long, ok), 2026);
    expect(stats.skippedTooLong).toBe(2);
    expect(sections.weekly).toBeUndefined();
    expect(sections.monthly).toEqual([{ text: "Workshop", hour: 12, remark: "Monthly", source: "calendar" }]); // exactly 12 h still counts
  });

  it("puts the biggest events first", () => {
    const evs = [
      event(["SUMMARY:Small", ...timed("20260105T090000", "20260105T093000"), "RRULE:FREQ=DAILY"]),
      event(["SUMMARY:Big", ...timed("20260105T100000", "20260105T120000"), "RRULE:FREQ=DAILY"]),
    ];
    expect(parseCalendarToSectionRows(cal(...evs), 2026).sections.daily.map((r) => r.text)).toEqual(["Big", "Small"]);
  });

  it("skips events the calendar's owner declined, and keeps ones other attendees declined", () => {
    const withAttendees = (summary: string, ...attendees: string[]) =>
      [
        "BEGIN:VCALENDAR",
        "X-WR-CALNAME:aziz@example.id",
        event([`SUMMARY:${summary}`, ...timed("20260105T090000", "20260105T100000"), "RRULE:FREQ=DAILY", ...attendees]),
        "END:VCALENDAR",
      ].join("\r\n");
    const declined = parseCalendarToSectionRows(
      withAttendees("Declined", "ATTENDEE;CN=Aziz;PARTSTAT=DECLINED;RSVP=TRUE:mailto:Aziz@Example.id", "ATTENDEE;PARTSTAT=ACCEPTED:mailto:boss@example.id"),
      2026
    );
    expect(declined.sections).toEqual({});
    expect(declined.stats.skippedDeclined).toBe(1);
    const others = parseCalendarToSectionRows(
      withAttendees("Others declined", "ATTENDEE;PARTSTAT=DECLINED:mailto:boss@example.id", "ATTENDEE;PARTSTAT=ACCEPTED:mailto:aziz@example.id"),
      2026
    );
    expect(others.sections.daily).toHaveLength(1);
    expect(others.stats.skippedDeclined).toBe(0);
  });

  it("does not guess an owner: with no calendar name nothing is treated as declined", () => {
    const ics = cal(event(["SUMMARY:X", ...timed("20260105T090000", "20260105T100000"), "RRULE:FREQ=DAILY", "ATTENDEE;PARTSTAT=DECLINED:mailto:aziz@example.id"]));
    expect(parseCalendarToSectionRows(ics, 2026).sections.daily).toHaveLength(1);
  });
});

import { seriesEndMs } from "./icalendar";

describe("COUNT-limited series", () => {
  it("estimates when a series with COUNT ends", () => {
    const start = Date.UTC(2025, 0, 6); // a Monday
    expect(seriesEndMs(start, { FREQ: "DAILY", COUNT: "10" })).toBe(start + 9 * 86_400_000);
    expect(seriesEndMs(start, { FREQ: "WEEKLY", COUNT: "4", BYDAY: "MO" })).toBeGreaterThan(start + 3 * 7 * 86_400_000);
    expect(seriesEndMs(start, { FREQ: "WEEKLY", COUNT: "4", BYDAY: "MO,WE" })).toBeLessThan(start + 3 * 7 * 86_400_000); // two a week: done sooner
    expect(seriesEndMs(start, { FREQ: "DAILY" })).toBeNull(); // no COUNT: no end
    expect(seriesEndMs(start, { FREQ: "DAILY", COUNT: "x" })).toBeNull();
  });

  it("skips a series that already finished before the year, keeps one still running", () => {
    const series = (start: string, end: string, rule: string) =>
      event(["SUMMARY:S", ...timed(start, end), `RRULE:${rule}`]);
    const ended = parseCalendarToSectionRows(cal(series("20240102T090000", "20240102T100000", "FREQ=DAILY;COUNT=5")), 2026);
    expect(ended.sections).toEqual({});
    expect(ended.stats.skippedOutsideYear).toBe(1);
    const running = parseCalendarToSectionRows(cal(series("20260102T090000", "20260102T100000", "FREQ=WEEKLY;COUNT=20;BYDAY=FR")), 2026);
    expect(running.sections.weekly).toHaveLength(1);
  });
});
