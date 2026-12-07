import { describe, expect, it } from "vitest";
import { buildDefectTrend, buildEpicRows, buildSeverityRows, selectIssues, MAX_TREND_DAYS, pickTickets, resolveRange, TICKETS_PER_EPIC, TICKETS_TOTAL, type BugRow } from "./testReportDefects";

const bug = (created: string | null, resolved: string | null = null, severity: string | null = "Major", more: Partial<BugRow> = {}): BugRow => ({
  created,
  resolved,
  severity,
  kind: "bug",
  epicKey: null,
  epicLabel: null,
  ...more,
});

describe("buildDefectTrend", () => {
  it("counts cumulative opened and closed per day, with open as the difference", () => {
    const out = buildDefectTrend([bug("2026-01-01", "2026-01-03"), bug("2026-01-02"), bug("2026-01-02", "2026-01-02")], "2026-01-01", "2026-01-03");
    expect(out?.points).toEqual([
      { date: "2026-01-01", opened: 1, closed: 0, open: 1 },
      { date: "2026-01-02", opened: 3, closed: 1, open: 2 },
      { date: "2026-01-03", opened: 3, closed: 2, open: 1 },
    ]);
    expect(out).toMatchObject({ totalOpened: 3, totalClosed: 2, stillOpen: 1 });
  });

  it("treats bugs created before the start as the opening balance", () => {
    const out = buildDefectTrend([bug("2025-12-01"), bug("2025-12-02", "2025-12-20"), bug("2025-12-03", "2026-01-02")], "2026-01-01", "2026-01-03");
    expect(out?.points[0]).toMatchObject({ opened: 3, closed: 1, open: 2 });
    expect(out?.points[2]).toMatchObject({ opened: 3, closed: 2, open: 1 });
  });

  it("ignores bugs created after the end and does not close bugs resolved after the end", () => {
    const out = buildDefectTrend([bug("2026-02-01"), bug("2026-01-01", "2026-02-05")], "2026-01-01", "2026-01-03");
    expect(out).toMatchObject({ totalOpened: 1, totalClosed: 0, stillOpen: 1 });
  });

  it("treats a resolution earlier than creation as closed on the creation day", () => {
    const out = buildDefectTrend([bug("2026-01-02", "2026-01-01")], "2026-01-01", "2026-01-03");
    expect(out?.points.map((p) => p.open)).toEqual([0, 0, 0]);
    expect(out?.totalClosed).toBe(1);
  });

  it("skips bugs without a creation date", () => {
    expect(buildDefectTrend([bug(null)], "2026-01-01", "2026-01-02")?.totalOpened).toBe(0);
  });

  it("reports the peak and the still-open bugs by severity, largest first", () => {
    const out = buildDefectTrend(
      [bug("2026-01-01", "2026-01-02", "Critical"), bug("2026-01-01", null, "Major"), bug("2026-01-01", null, "Major"), bug("2026-01-02", null, null)],
      "2026-01-01",
      "2026-01-03"
    );
    expect(out?.maxOpen).toEqual({ value: 3, date: "2026-01-01" });
    expect(out?.openBySeverity).toEqual([
      { severity: "Major", count: 2 },
      { severity: "No severity", count: 1 },
    ]);
  });

  it("returns null for a reversed or too long range", () => {
    expect(buildDefectTrend([], "2026-01-03", "2026-01-01")).toBeNull();
    expect(buildDefectTrend([], "2024-01-01", "2026-01-01")).toBeNull();
    expect(MAX_TREND_DAYS).toBeGreaterThan(300);
  });
});

describe("buildEpicRows", () => {
  const e = (key: string | null, label: string | null, kind: BugRow["kind"], created: string, resolved: string | null = null) =>
    bug(created, resolved, "Major", { epicKey: key, epicLabel: label, kind });

  it("groups by epic with bugs, defects, closed, open and percent closed, and agrees with the trend total", () => {
    const rows = [
      e("ABC-1", "Checkout", "bug", "2026-01-01", "2026-01-05"),
      e("ABC-1", "Checkout", "defect", "2026-01-02"),
      e("ABC-1", "Checkout", "defect", "2026-01-03"),
      e("ABC-2", null, "bug", "2026-01-02", "2026-01-02"),
    ];
    const out = buildEpicRows(rows, "2026-01-31");
    expect(out[0]).toMatchObject({ key: "ABC-1", label: "Checkout (ABC-1)", bugs: 1, defects: 2, total: 3, closed: 1, open: 2, closedPct: 33.3 });
    expect(out[1]).toMatchObject({ key: "ABC-2", label: "ABC-2", total: 1, open: 0, closedPct: 100 });
    expect(out.reduce((n, r) => n + r.total, 0)).toBe(buildDefectTrend(rows, "2026-01-01", "2026-01-31")?.totalOpened);
  });

  it("puts items without an epic in one row, last, and ignores items created after the end or resolved after it", () => {
    const out = buildEpicRows(
      [e(null, null, "bug", "2026-01-01"), e("ABC-1", "A", "bug", "2026-01-01", "2026-03-01"), e("ABC-1", "A", "bug", "2026-04-01")],
      "2026-02-01"
    );
    expect(out.map((r) => r.key)).toEqual(["ABC-1", "__no_epic__"]);
    expect(out[0]).toMatchObject({ total: 1, closed: 0, open: 1 });
    expect(out[1]).toMatchObject({ label: "No epic", noEpic: true });
  });

  it("sorts by still-open, then total", () => {
    const out = buildEpicRows(
      [e("ABC-1", "A", "bug", "2026-01-01", "2026-01-02"), e("ABC-1", "A", "bug", "2026-01-01", "2026-01-02"), e("ABC-2", "B", "bug", "2026-01-01"), e("ABC-3", "C", "bug", "2026-01-01")],
      "2026-02-01"
    );
    expect(out.map((r) => r.key)).toEqual(["ABC-2", "ABC-3", "ABC-1"]);
  });
});

describe("resolveRange", () => {
  const today = "2026-06-30";
  it("keeps a given range and rejects a reversed or too long one", () => {
    expect(resolveRange([], "2026-01-01", "2026-02-01", today)).toEqual({ start: "2026-01-01", end: "2026-02-01", clamped: false });
    expect(resolveRange([], "2026-02-01", "2026-01-01", today)).toBeNull();
    expect(resolveRange([], "2024-01-01", "2026-01-01", today)).toBeNull();
  });

  it("defaults the end to today and the start to the earliest creation date in scope", () => {
    expect(resolveRange([bug("2026-03-10"), bug("2026-02-01")], "", "", today)).toEqual({ start: "2026-02-01", end: today, clamped: false });
  });

  it("clamps an older earliest date to the maximum span and flags it", () => {
    const out = resolveRange([bug("2020-01-01")], "", "", today);
    expect(out?.clamped).toBe(true);
    expect(enumerateDays(out!.start, out!.end)).toBe(MAX_TREND_DAYS);
  });

  it("falls back to 30 days when nothing is in scope, and ignores bugs created after the end", () => {
    expect(resolveRange([], "", "", today)).toEqual({ start: "2026-06-01", end: today, clamped: false });
    expect(resolveRange([bug("2026-09-01")], "", "2026-01-31", today)).toEqual({ start: "2026-01-02", end: "2026-01-31", clamped: false });
  });
});

describe("pickTickets", () => {
  const t = (key: string, created: string, resolved: string | null, epicKey: string | null, kind: BugRow["kind"] = "bug") =>
    bug(created, resolved, "Major", { key, summary: `${key} summary`, status: resolved ? "Done" : "Open", epicKey, epicLabel: epicKey ? "E" : null, kind });

  it("lists each epic's tickets, still-open first then newest, in the table's epic order", () => {
    const bugs = [t("A-1", "2026-01-01", "2026-01-05", "E-1"), t("A-2", "2026-01-02", null, "E-1"), t("A-3", "2026-01-03", null, "E-1"), t("B-1", "2026-01-01", null, "E-2", "defect")];
    const out = pickTickets(bugs, buildEpicRows(bugs, "2026-02-01"), "2026-02-01");
    expect(out.map((x) => x.key)).toEqual(["A-3", "A-2", "A-1", "B-1"]);
    expect(out[2]).toMatchObject({ closed: true, status: "Done", severity: "Major", epicKey: "E-1" });
    expect(out[3]).toMatchObject({ kind: "defect", closed: false });
  });

  it("puts items without an epic in the No epic group and skips rows without a key or created after the end", () => {
    const bugs = [t("A-1", "2026-01-01", null, null), t("A-2", "2026-03-01", null, null), bug("2026-01-01")];
    const out = pickTickets(bugs, buildEpicRows(bugs, "2026-02-01"), "2026-02-01");
    expect(out.map((x) => x.key)).toEqual(["A-1"]);
    expect(out[0].epicKey).toBeNull();
  });

  it("caps tickets per epic and in total", () => {
    const many = Array.from({ length: TICKETS_PER_EPIC + 10 }, (_, i) => t(`A-${i + 1}`, "2026-01-01", null, "E-1"));
    expect(pickTickets(many, buildEpicRows(many, "2026-02-01"), "2026-02-01")).toHaveLength(TICKETS_PER_EPIC);
    const wide = Array.from({ length: 40 }, (_, e) => Array.from({ length: 40 }, (_, i) => t(`W${e}-${i + 1}`, "2026-01-01", null, `E-${e + 1}`))).flat();
    expect(pickTickets(wide, buildEpicRows(wide, "2026-02-01"), "2026-02-01")).toHaveLength(TICKETS_TOTAL);
  });
});

describe("buildSeverityRows", () => {
  const sv = (severity: string | null, created: string, resolved: string | null = null) => bug(created, resolved, severity);

  it("counts open and closed per severity and the share of all items", () => {
    const out = buildSeverityRows(
      [sv("Critical", "2026-01-01"), sv("Critical", "2026-01-01", "2026-01-05"), sv("Minor", "2026-01-02", "2026-01-03"), sv("Minor", "2026-01-02", "2026-01-03"), sv("Minor", "2026-01-02")],
      "2026-02-01"
    );
    expect(out).toEqual([
      { severity: "Critical", open: 1, closed: 1, total: 2, pct: 40 },
      { severity: "Minor", open: 1, closed: 2, total: 3, pct: 60 },
    ]);
  });

  it("orders the usual names by severity, then other names A to Z, with no severity last", () => {
    const out = buildSeverityRows(
      [sv(null, "2026-01-01"), sv("Trivial", "2026-01-01"), sv("Zeta", "2026-01-01"), sv("Major", "2026-01-01"), sv("Alpha", "2026-01-01"), sv("Critical", "2026-01-01"), sv("Minor", "2026-01-01")],
      "2026-02-01"
    );
    expect(out.map((r) => r.severity)).toEqual(["Critical", "Major", "Minor", "Trivial", "Alpha", "Zeta", "No severity"]);
  });

  it("agrees with the trend: ignores items created after the end and does not close items resolved after it", () => {
    const rows = [sv("Major", "2026-01-01", "2026-03-01"), sv("Major", "2026-04-01")];
    const out = buildSeverityRows(rows, "2026-02-01");
    expect(out).toEqual([{ severity: "Major", open: 1, closed: 0, total: 1, pct: 100 }]);
    expect(out.reduce((n, r) => n + r.total, 0)).toBe(buildDefectTrend(rows, "2026-01-01", "2026-02-01")?.totalOpened);
  });

  it("is empty for nothing in scope", () => {
    expect(buildSeverityRows([], "2026-02-01")).toEqual([]);
  });
});

describe("selectIssues", () => {
  const item = (key: string, created: string, resolved: string | null, kind: BugRow["kind"], epicKey: string | null, severity: string | null) =>
    bug(created, resolved, severity, { key, summary: `${key} summary`, status: resolved ? "Done" : "Open", kind, epicKey, epicLabel: epicKey ? "Epic" : null });
  const rows = [
    item("A-1", "2026-01-01", "2026-01-05", "bug", "E-1", "Critical"),
    item("A-2", "2026-01-02", null, "defect", "E-1", "Critical"),
    item("A-3", "2026-01-03", null, "defect", "E-1", "Major"),
    item("B-1", "2026-01-04", "2026-01-06", "bug", "E-2", "Major"),
    item("C-1", "2026-01-05", null, "bug", null, null),
    item("D-1", "2026-03-01", null, "bug", "E-1", "Major"), // created after the end
    item("D-2", "2026-01-05", "2026-03-01", "bug", "E-1", "Major"), // resolved after the end: still open at the end
  ];
  const end = "2026-02-01";
  const keys = (f: Parameters<typeof selectIssues>[2]) => selectIssues(rows, end, f).map((i) => i.key);

  it("returns the issues for each metric of an epic, still-open first then newest", () => {
    expect(keys({ metric: "total", epicKey: "E-1" })).toEqual(["D-2", "A-3", "A-2", "A-1"]);
    expect(keys({ metric: "bugs", epicKey: "E-1" })).toEqual(["D-2", "A-1"]);
    expect(keys({ metric: "defects", epicKey: "E-1" })).toEqual(["A-3", "A-2"]);
    expect(keys({ metric: "closed", epicKey: "E-1" })).toEqual(["A-1"]);
    expect(keys({ metric: "open", epicKey: "E-1" })).toEqual(["D-2", "A-3", "A-2"]);
  });

  it("filters by severity, including items with none, and by no epic", () => {
    expect(keys({ metric: "total", severity: "Critical" })).toEqual(["A-2", "A-1"]);
    expect(keys({ metric: "open", severity: "Major" })).toEqual(["D-2", "A-3"]);
    expect(keys({ metric: "total", severity: "No severity" })).toEqual(["C-1"]);
    expect(keys({ metric: "total", epicKey: "__no_epic__" })).toEqual(["C-1"]);
  });

  it("agrees with every number in the epic and severity tables", () => {
    for (const row of buildEpicRows(rows, end)) {
      expect(keys({ metric: "bugs", epicKey: row.key })).toHaveLength(row.bugs);
      expect(keys({ metric: "defects", epicKey: row.key })).toHaveLength(row.defects);
      expect(keys({ metric: "total", epicKey: row.key })).toHaveLength(row.total);
      expect(keys({ metric: "closed", epicKey: row.key })).toHaveLength(row.closed);
      expect(keys({ metric: "open", epicKey: row.key })).toHaveLength(row.open);
    }
    for (const row of buildSeverityRows(rows, end)) {
      expect(keys({ metric: "open", severity: row.severity })).toHaveLength(row.open);
      expect(keys({ metric: "closed", severity: row.severity })).toHaveLength(row.closed);
      expect(keys({ metric: "total", severity: row.severity })).toHaveLength(row.total);
    }
    const trend = buildDefectTrend(rows, "2026-01-01", end)!;
    expect(keys({ metric: "total" })).toHaveLength(trend.totalOpened);
    expect(keys({ metric: "closed" })).toHaveLength(trend.totalClosed);
    expect(keys({ metric: "open" })).toHaveLength(trend.stillOpen);
  });

  it("skips rows without a key and carries the fields the popup shows", () => {
    const out = selectIssues([bug("2026-01-01"), item("X-1", "2026-01-01", null, "bug", "E-9", "Minor")], end, { metric: "total" });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ key: "X-1", summary: "X-1 summary", kind: "bug", status: "Open", severity: "Minor", closed: false, epicKey: "E-9", epicLabel: "Epic", created: "2026-01-01", resolved: null });
  });
});

const enumerateDays = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;
