import { describe, expect, it } from "vitest";
import {
  CHECKLIST_LABEL_MAX,
  CHECKLIST_MAX_ITEMS,
  DEFAULT_CHECKLIST,
  checklistProgress,
  defaultChecklist,
  parseChecklist,
  parseReleasedOn,
  readChecklist,
  releaseState,
} from "./testReportRelease";

describe("parseChecklist", () => {
  it("accepts a list of labelled ticks, trimming the labels", () => {
    expect(parseChecklist([{ label: "  Deployed ", done: true }, { label: "Notified", done: false }])).toEqual([
      { label: "Deployed", done: true },
      { label: "Notified", done: false },
    ]);
    expect(parseChecklist([])).toEqual([]);
  });

  it("rejects the wrong shape, an empty or over-long label, and too many items", () => {
    expect(parseChecklist("x")).toBeNull();
    expect(parseChecklist([null])).toBeNull();
    expect(parseChecklist([{ label: "A" }])).toBeNull();
    expect(parseChecklist([{ label: "A", done: "yes" }])).toBeNull();
    expect(parseChecklist([{ label: "  ", done: false }])).toBeNull();
    expect(parseChecklist([{ label: "x".repeat(CHECKLIST_LABEL_MAX + 1), done: false }])).toBeNull();
    expect(parseChecklist(Array.from({ length: CHECKLIST_MAX_ITEMS + 1 }, () => ({ label: "A", done: false })))).toBeNull();
    expect(parseChecklist(Array.from({ length: CHECKLIST_MAX_ITEMS }, () => ({ label: "A", done: false })))).toHaveLength(CHECKLIST_MAX_ITEMS);
  });
});

describe("readChecklist", () => {
  it("gives the default list when nothing was saved, and what was saved otherwise", () => {
    expect(readChecklist([]).map((i) => i.label)).toEqual([...DEFAULT_CHECKLIST]);
    expect(readChecklist(null)).toEqual(defaultChecklist());
    expect(readChecklist("garbage")).toEqual(defaultChecklist());
    expect(readChecklist([{ label: "Only this", done: true }])).toEqual([{ label: "Only this", done: true }]);
    expect(defaultChecklist().every((i) => !i.done)).toBe(true);
  });
});

describe("parseReleasedOn", () => {
  it("accepts a real date, and blank or null as none", () => {
    expect(parseReleasedOn("2026-11-01")).toBe("2026-11-01");
    expect(parseReleasedOn("")).toBeNull();
    expect(parseReleasedOn(null)).toBeNull();
    expect(parseReleasedOn(undefined)).toBeNull();
  });

  it("rejects anything else", () => {
    for (const bad of ["2026-13-01", "2026-02-30", "tomorrow", "01/11/2026", 20261101, {}]) expect(parseReleasedOn(bad), String(bad)).toBeUndefined();
  });
});

describe("releaseState", () => {
  it("is released from the day itself, scheduled before it, and not released with no date", () => {
    expect(releaseState("2026-11-01", "2026-11-01")).toEqual({ kind: "released", date: "2026-11-01" });
    expect(releaseState("2026-10-01", "2026-11-01")).toEqual({ kind: "released", date: "2026-10-01" });
    expect(releaseState("2026-11-02", "2026-11-01")).toEqual({ kind: "scheduled", date: "2026-11-02" });
    expect(releaseState(null, "2026-11-01")).toEqual({ kind: "not_released" });
    expect(releaseState("", "2026-11-01")).toEqual({ kind: "not_released" });
  });
});

describe("checklistProgress", () => {
  it("counts the ticked items", () => {
    expect(checklistProgress([{ label: "A", done: true }, { label: "B", done: false }, { label: "C", done: true }])).toEqual({ done: 2, total: 3 });
    expect(checklistProgress([])).toEqual({ done: 0, total: 0 });
  });
});
