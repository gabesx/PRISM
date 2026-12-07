import { describe, expect, it } from "vitest";
import { createVisitTimer, IDLE_AFTER_MS, VISIT_CAP_MS } from "./visitTimer";

const MIN = 60_000;

describe("createVisitTimer", () => {
  it("counts time while the user keeps interacting", () => {
    const t = createVisitTimer(0);
    t.interact(2 * MIN);
    t.interact(4 * MIN);
    expect(t.read(5 * MIN)).toBe(5 * MIN);
  });

  it("pauses after 5 minutes without interaction", () => {
    const t = createVisitTimer(0);
    expect(t.read(IDLE_AFTER_MS + 20 * MIN)).toBe(IDLE_AFTER_MS);
  });

  it("resumes on the next interaction without counting the idle gap", () => {
    const t = createVisitTimer(0);
    t.interact(30 * MIN);
    expect(t.read(32 * MIN)).toBe(IDLE_AFTER_MS + 2 * MIN);
  });

  it("does not count a gap just under the idle limit as idle", () => {
    const t = createVisitTimer(0);
    t.interact(IDLE_AFTER_MS - 1000);
    t.interact(2 * IDLE_AFTER_MS - 2000);
    expect(t.read(2 * IDLE_AFTER_MS - 2000)).toBe(2 * IDLE_AFTER_MS - 2000);
  });

  it("caps a visit at 2 hours of active time", () => {
    const t = createVisitTimer(0);
    for (let at = MIN; at <= 3 * 60 * MIN; at += MIN) t.interact(at);
    expect(t.read(3 * 60 * MIN)).toBe(VISIT_CAP_MS);
  });

  it("reads are idempotent and never go backwards", () => {
    const t = createVisitTimer(1000);
    const first = t.read(1000 + MIN);
    expect(t.read(1000 + MIN)).toBe(first);
    expect(t.read(1000)).toBe(first);
  });
});
