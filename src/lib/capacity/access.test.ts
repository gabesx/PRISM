import { describe, expect, it, vi } from "vitest";

const settings: Record<string, unknown> = {};
vi.mock("@/lib/settings", () => ({ getSetting: async (k: string) => { if (k === "boom") throw new Error("x"); return settings[k]; } }));
const { can, planningEnabled, CAPACITY_CAPABILITIES, grantName } = await import("./access");

const u = (role: string, extra: string[] | null = null) => ({ role, extraPermissions: extra ? JSON.stringify(extra) : null });

describe("Phase 4 capability matrix", () => {
  const allowed = (role: string) => CAPACITY_CAPABILITIES.filter((c) => can(u(role), c));
  it("admin has everything; plain users have nothing", () => {
    expect(allowed("admin")).toEqual([...CAPACITY_CAPABILITIES]);
    expect(allowed("user")).toEqual([]);
  });
  it("managers plan and manage risks but cannot override computed hours", () => {
    expect(allowed("manager")).toEqual(["capacity.view_squad", "capacity.view_individual", "capacity.edit", "capacity.snapshot", "forecast.run", "forecast.save_scenario", "risks.view", "risks.manage", "workforce.scenario"]);
  });
  it("supervisors see aggregates only: no individual data, no edits, no managing", () => {
    expect(allowed("supervisor")).toEqual(["capacity.view_squad", "forecast.run", "risks.view"]);
  });
  it("Workforce Analysis scenarios: managers by default, planning leads by per-user grant, supervisors and plain users not", () => {
    expect(can(u("manager"), "workforce.scenario")).toBe(true);
    expect(can(u("admin"), "workforce.scenario")).toBe(true);
    expect(can(u("supervisor"), "workforce.scenario")).toBe(false); // although a supervisor may run forecasts
    expect(can(u("supervisor"), "forecast.run")).toBe(true);
    expect(can(u("supervisor", [grantName("workforce.scenario")]), "workforce.scenario")).toBe(true); // an authorised planning lead
    expect(grantName("workforce.scenario")).toBe("workforce_scenario");
    expect(can(u("user", ["workforce_scenario"]), "workforce.scenario")).toBe(false); // the grant never replaces access_performance
  });
  it("an extra grant adds exactly one capability, and unknown roles get none", () => {
    expect(can(u("manager", [grantName("capacity.override")]), "capacity.override")).toBe(true);
    expect(can(u("supervisor", ["capacity_edit"]), "capacity.edit")).toBe(true);
    expect(can(u("supervisor", ["capacity_edit"]), "capacity.view_individual")).toBe(false);
    expect(allowed("intern")).toEqual([]);
  });
  it("an extra grant cannot help a user who lacks the base access_performance permission", () => {
    expect(can(u("user", ["capacity_edit", "capacity_view_squad"]), "capacity.edit")).toBe(false);
  });
});

describe("planning switches", () => {
  it("are OFF unless explicitly true, and an unreadable setting is OFF", async () => {
    expect(await planningEnabled("capacity")).toBe(false);
    settings["planning.capacity_enabled"] = "true";
    expect(await planningEnabled("capacity")).toBe(false);
    settings["planning.capacity_enabled"] = true;
    expect(await planningEnabled("capacity")).toBe(true);
    expect(await planningEnabled("forecast")).toBe(false);
    expect(await planningEnabled("risks")).toBe(false);
  });
});
