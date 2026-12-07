import { describe, expect, it, vi } from "vitest";
import type { PerfConfig } from "./config";

vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: vi.fn() }, syncDb: () => ({}) }));
vi.mock("@/lib/settings", () => ({ getAllSettings: async () => ({}), getSetting: async () => undefined }));
const { inProgressSpan, inProgressIntervals } = await import("./inProgressSpan");
const { inProgressFromTransitions } = await import("./jira");

const cfg = { inProgressStatusNamePatterns: ["progress"], excludedStatusPatterns: ["cancel"] } as unknown as PerfConfig;
const tr = (at: string, from: string | null, to: string) => ({ at, from, to });

describe("inProgressSpan", () => {
  it("first entry and last exit of a plain pass through In Progress", () => {
    const r = inProgressSpan([tr("2026-01-01T10:00:00Z", "To Do", "In Progress"), tr("2026-01-01T14:00:00Z", "In Progress", "In review")], "2026-01-01", "In review", cfg);
    expect(r).toEqual({ enteredAt: "2026-01-01T10:00:00Z", leftAt: "2026-01-01T14:00:00Z" });
  });

  it("an issue that bounced keeps the FIRST entry and the LAST exit", () => {
    const r = inProgressSpan(
      [
        tr("2026-01-01T10:00:00Z", "To Do", "In Progress"),
        tr("2026-01-01T12:00:00Z", "In Progress", "To Do"),
        tr("2026-01-03T09:00:00Z", "To Do", "In Progress"),
        tr("2026-01-03T12:00:00Z", "In Progress", "Done"),
      ],
      "2026-01-01",
      "Done",
      cfg
    );
    expect(r).toEqual({ enteredAt: "2026-01-01T10:00:00Z", leftAt: "2026-01-03T12:00:00Z" });
  });

  it("an issue back in progress after an exit has no exit: it is still open", () => {
    const r = inProgressSpan([tr("2026-01-01T10:00:00Z", "To Do", "In Progress"), tr("2026-01-01T12:00:00Z", "In Progress", "To Do"), tr("2026-01-02T09:00:00Z", "To Do", "In Progress")], "2026-01-01", "In Progress", cfg);
    expect(r).toEqual({ enteredAt: "2026-01-01T10:00:00Z", leftAt: null });
  });

  it("a move between two In Progress statuses is neither an entry nor an exit", () => {
    // "In Progress" -> "Code In Progress" are both in progress by name.
    const r = inProgressSpan(
      [tr("2026-01-01T10:00:00Z", "To Do", "In Progress"), tr("2026-01-01T11:00:00Z", "In Progress", "Code In Progress"), tr("2026-01-01T15:00:00Z", "Code In Progress", "Done")],
      "2026-01-01",
      "Done",
      cfg
    );
    expect(r).toEqual({ enteredAt: "2026-01-01T10:00:00Z", leftAt: "2026-01-01T15:00:00Z" });
  });

  it("never in progress: both null", () => {
    expect(inProgressSpan([tr("2026-01-01T10:00:00Z", "To Do", "In review"), tr("2026-01-01T11:00:00Z", "In review", "Done")], "2026-01-01", "Done", cfg)).toEqual({ enteredAt: null, leftAt: null });
    expect(inProgressSpan([], "2026-01-01", "To Do", cfg)).toEqual({ enteredAt: null, leftAt: null });
  });

  it("created straight into In Progress: entered at creation", () => {
    const r = inProgressSpan([tr("2026-01-02T10:00:00Z", "In Progress", "Done")], "2026-01-01T08:00:00Z", "Done", cfg);
    expect(r).toEqual({ enteredAt: "2026-01-01T08:00:00Z", leftAt: "2026-01-02T10:00:00Z" });
  });

  it("an issue that never changed and sits In Progress entered at creation and has not left", () => {
    expect(inProgressSpan([], "2026-01-01T08:00:00Z", "In Progress", cfg)).toEqual({ enteredAt: "2026-01-01T08:00:00Z", leftAt: null });
  });

  it("orders by instant, not by the order given or the spelling of the offset", () => {
    const r = inProgressSpan([tr("2026-01-01T14:00:00+00:00", "In Progress", "Done"), tr("2026-01-01T18:00:00+07:00", "To Do", "In Progress")], "2026-01-01", "Done", cfg);
    expect(r).toEqual({ enteredAt: "2026-01-01T18:00:00+07:00", leftAt: "2026-01-01T14:00:00+00:00" });
  });
});

describe("inProgressIntervals", () => {
  const NOW = Date.parse("2026-03-20T00:00:00Z");
  const m = (iso: string) => Date.parse(iso);
  const secondsOf = (iv: Array<[number, number]>) => iv.reduce((n, [a, b]) => n + Math.round((b - a) / 1000), 0);

  it("one stretch per pass through In Progress; a move between two In Progress statuses continues it", () => {
    const t = [
      tr("2026-01-01T10:00:00Z", "To Do", "In Progress"),
      tr("2026-01-01T11:00:00Z", "In Progress", "Code In Progress"),
      tr("2026-01-01T12:00:00Z", "Code In Progress", "In review"),
      tr("2026-01-02T09:00:00Z", "In review", "In Progress"),
      tr("2026-01-02T10:00:00Z", "In Progress", "Done"),
    ];
    expect(inProgressIntervals(t, "2026-01-01T08:00:00Z", "Done", cfg, NOW)).toEqual([
      [m("2026-01-01T10:00:00Z"), m("2026-01-01T12:00:00Z")],
      [m("2026-01-02T09:00:00Z"), m("2026-01-02T10:00:00Z")],
    ]);
  });

  it("the open stretch runs to now; created straight into In Progress starts at creation", () => {
    expect(inProgressIntervals([tr("2026-03-19T10:00:00Z", "To Do", "In Progress")], "2026-03-01", "In Progress", cfg, NOW)).toEqual([[m("2026-03-19T10:00:00Z"), NOW]]);
    expect(inProgressIntervals([tr("2026-01-02T10:00:00Z", "In Progress", "Done")], "2026-01-01T08:00:00Z", "Done", cfg, NOW)).toEqual([[m("2026-01-01T08:00:00Z"), m("2026-01-02T10:00:00Z")]]);
  });

  it("never in progress gives none", () => {
    expect(inProgressIntervals([tr("2026-01-01T10:00:00Z", "To Do", "In review")], "2026-01-01", "In review", cfg, NOW)).toEqual([]);
    expect(inProgressIntervals([], "2026-01-01", "To Do", cfg, NOW)).toEqual([]);
  });

  it("always adds up to exactly the hours figure inProgressFromTransitions reports", () => {
    const cases: Array<[ReturnType<typeof tr>[], string | null, string | null]> = [
      [[tr("2026-01-01T10:00:00Z", "To Do", "In Progress"), tr("2026-01-01T14:00:00Z", "In Progress", "In review")], "2026-01-01", "In review"],
      [[tr("2026-01-01T10:00:00Z", "To Do", "In Progress"), tr("2026-01-01T12:00:00Z", "In Progress", "To Do"), tr("2026-01-03T09:00:00Z", "To Do", "In Progress"), tr("2026-01-03T12:00:00Z", "In Progress", "Done")], "2026-01-01", "Done"],
      [[tr("2026-03-19T10:00:00Z", "To Do", "In Progress")], "2026-03-01", "In Progress"],
      [[tr("2026-01-02T10:00:00Z", "In Progress", "Done")], "2026-01-01T08:00:00Z", "Done"],
      [[tr("2026-01-01T10:00:00Z", "To Do", "In Progress"), tr("2026-01-01T10:00:00Z", "In Progress", "In review")], "2026-01-01", "In review"],
    ];
    for (const [t, created, status] of cases) {
      const total = inProgressFromTransitions(t, created, cfg, NOW, status).inProgressSeconds ?? 0;
      expect(secondsOf(inProgressIntervals(t, created, status, cfg, NOW))).toBe(total);
    }
  });
});
