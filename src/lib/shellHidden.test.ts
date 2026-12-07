import { beforeEach, describe, expect, it, vi } from "vitest";

const on = { capacity: true, forecast: true, risks: true, metrics: true, reliability: true, qmetrics: true, release: true, prism: true };
let hiddenSetting: unknown = [];
vi.mock("@/lib/settings", () => ({ getSetting: async () => hiddenSetting }));
vi.mock("@/lib/capacity/access", () => ({ planningEnabled: async (k: "capacity" | "forecast" | "risks") => on[k] }));
vi.mock("@/lib/delivery/access", () => ({ deliveryEnabled: async (k: "metrics" | "reliability") => (k === "metrics" ? on.metrics : on.reliability) }));
vi.mock("@/lib/quality/access", () => ({ qualityEnabled: async (k: "metrics" | "release") => (k === "metrics" ? on.qmetrics : on.release) }));
vi.mock("@/lib/prism/flags", () => ({ prismEnabled: async () => on.prism }));

const { hiddenFeatureIds } = await import("./shellHidden");
beforeEach(() => {
  Object.keys(on).forEach((k) => ((on as Record<string, boolean>)[k] = true));
  hiddenSetting = [];
});

describe("hiddenFeatureIds (one list for both shells)", () => {
  it("is empty when everything is switched on and nothing is hidden", async () => {
    expect(await hiddenFeatureIds()).toEqual([]);
  });
  it("includes what an administrator hid, ignoring unknown ids", async () => {
    hiddenSetting = ["trends", "not-a-feature"];
    expect(await hiddenFeatureIds()).toEqual(["trends"]);
  });
  it("hides each page group whose switch is off, exactly as the performance shell always did", async () => {
    on.capacity = false; on.metrics = false; on.qmetrics = false; on.release = false;
    expect((await hiddenFeatureIds()).sort()).toEqual(["capacity", "ci-health", "defect-intelligence", "delivery-overview", "dora", "pr-flow", "quality-overview", "release-quality", "test-coverage"].sort());
  });
  it("hides only the PRISM home while PRISM is off: the settings page stays reachable, it is how PRISM is switched on", async () => {
    on.prism = false;
    expect(await hiddenFeatureIds()).toEqual(["prism-home"]);
  });
  it("does not repeat an id that is both hidden by an administrator and switched off", async () => {
    hiddenSetting = ["capacity"]; on.capacity = false;
    expect(await hiddenFeatureIds()).toEqual(["capacity"]);
  });
});
