import { describe, expect, it, vi } from "vitest";
import { hourPass, minutePass, type SchedulerDeps } from "@/lib/scheduler";

const deps = (over: Partial<SchedulerDeps> = {}): SchedulerDeps => ({
  enabled: async () => true,
  sweepInbox: vi.fn(async () => ({ claimed: 2, done: 2, failed: 0 })),
  syncMinuteTick: vi.fn(async () => ({ queue: { claimed: 1, done: 1, failed: 0, released: 0 } })),
  prismTick: vi.fn(async () => ({})),
  log: vi.fn(),
  error: vi.fn(),
  ...over,
});

describe("scheduler passes", () => {
  it("does nothing at all while PRISM is switched off", async () => {
    const d = deps({ enabled: async () => false });
    await minutePass(d);
    await hourPass(d);
    expect(d.sweepInbox).not.toHaveBeenCalled();
    expect(d.syncMinuteTick).not.toHaveBeenCalled();
    expect(d.prismTick).not.toHaveBeenCalled();
  });
  it("the minute pass applies webhooks, then refreshes the queued pull requests", async () => {
    const d = deps();
    await minutePass(d);
    expect(d.sweepInbox).toHaveBeenCalledOnce();
    expect(d.syncMinuteTick).toHaveBeenCalledOnce();
    expect(d.prismTick).not.toHaveBeenCalled();
  });
  it("the hourly pass runs the full tick", async () => {
    const d = deps();
    await hourPass(d);
    expect(d.prismTick).toHaveBeenCalledOnce();
  });
  it("a failing pass is logged and never thrown", async () => {
    const d = deps({ sweepInbox: async () => { throw new Error("db down"); }, prismTick: async () => { throw new Error("github down"); } });
    await expect(minutePass(d)).resolves.toBeUndefined();
    await expect(hourPass(d)).resolves.toBeUndefined();
    expect(d.error).toHaveBeenCalledTimes(2);
  });
});
