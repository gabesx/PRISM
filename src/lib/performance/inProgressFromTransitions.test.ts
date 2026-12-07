import { describe, expect, it } from "vitest";
import type { PerfConfig } from "./config";

// jira.ts pulls in the settings store; only the pure calculation is under test here.
import { vi } from "vitest";
vi.mock("@/lib/settings", () => ({ getAllSettings: async () => ({}), getSetting: async () => undefined }));
const { inProgressFromTransitions } = await import("./jira");

const cfg = { inProgressStatusNamePatterns: ["progress"], excludedStatusPatterns: [] } as unknown as PerfConfig;
const H = 3600_000;
const t0 = Date.parse("2026-01-01T00:00:00Z");
const at = (h: number) => new Date(t0 + h * H).toISOString();

describe("inProgressFromTransitions", () => {
  it("adds up each interval spent in an in-progress status, however many times it was entered", () => {
    const r = inProgressFromTransitions(
      [
        { at: at(10), from: "To Do", to: "In Progress" },
        { at: at(14), from: "In Progress", to: "In review" },
        { at: at(20), from: "In review", to: "In Progress" },
        { at: at(22), from: "In Progress", to: "Done" },
      ],
      at(0),
      cfg,
      t0 + 100 * H
    );
    expect(r.inProgressSeconds).toBe(6 * 3600);
    expect(r.statusLog).toHaveLength(4);
  });

  it("counts a still-open in-progress interval up to now, and sorts transitions given out of order", () => {
    const r = inProgressFromTransitions(
      [
        { at: at(12), from: "In review", to: "In Progress" },
        { at: at(5), from: "To Do", to: "In review" },
      ],
      at(0),
      cfg,
      t0 + 20 * H
    );
    expect(r.inProgressSeconds).toBe(8 * 3600);
  });

  it("is null when the issue was never in progress", () => {
    expect(inProgressFromTransitions([{ at: at(3), from: "To Do", to: "Done" }], at(0), cfg, t0 + 9 * H).inProgressSeconds).toBeNull();
  });
});
