import { beforeEach, describe, expect, it, vi } from "vitest";

// Organisation settings are the source of truth for what an issue type IS; Phase 6 mappings only assign roles to them.
const settings: Record<string, unknown> = {};
const calls: string[] = [];
const db = { stored: [] as { kind: string; value: string }[] };
vi.mock("@/lib/settings", () => ({
  getSetting: async (k: string) => { calls.push(`get:${k}`); return settings[k]; },
  setSetting: async () => { calls.push("SET"); },
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    qualitySourceMapping: {
      findMany: async () => { calls.push("mapping.findMany"); return db.stored; },
      create: async () => { calls.push("mapping.create"); return { id: 1, kind: "x", value: "y" }; },
    },
    $transaction: async () => { calls.push("TRANSACTION"); throw new Error("must not be reached"); },
  },
}));

const m = await import("./mappings");
const { createMapping, MappingError } = await import("./sources/mappingsStore");
const { deriveRef } = await import("./ingest/derive");

const ORG: import("./mappings").OrgTypes = {
  defect: ["Defect", "Defect Sub-task", "Defect Task", "Bug"],
  test: ["Test Execution", "Sub Test Execution", "Test"],
  container: ["Epic", "Release Tracker", "Test Plan", "Test Set", "Idea"],
};
const stored = (over: Partial<Record<import("./mappings").MappingKind, string[]>> = {}) => ({ ...m.emptyMappings(), ...over });
const resolve = (s = stored(), org = ORG) => m.resolveMappings(s, org);

beforeEach(() => {
  for (const k of Object.keys(settings)) delete settings[k];
  calls.length = 0;
  db.stored = [];
});

describe("organisation settings are inherited, not copied", () => {
  it("defect types come from the organisation list (defect + bug names) with nothing saved in Phase 6", () => {
    const r = resolve();
    expect(r.effective.defect_type).toEqual(["Defect", "Defect Sub-task", "Defect Task", "Bug"]);
    expect(r.sources.defect_type).toBe("settings");
    expect(r.conflicts).toEqual([]);
    expect(m.mappingGaps(r.effective).defects).toBeNull();
  });
  it("kinds the organisation does not define stay Phase 6 mappings, and are 'none' until an admin maps them", () => {
    const r = resolve();
    for (const k of ["requirement_type", "test_type", "test_execution_type", "release_tracker_type", "link_tests", "severity_critical"] as const) {
      expect(r.effective[k], k).toEqual([]);
      expect(r.sources[k], k).toBe("none");
    }
    expect(m.mappingGaps(r.effective).requirements).toMatch(/No issue type is mapped as a requirement/);
  });
  it("a stored value that equals the organisation's is not duplicated, whatever its case", () => {
    const r = resolve(stored({ defect_type: ["bug", "DEFECT TASK"] }));
    expect(r.effective.defect_type).toEqual(["Defect", "Defect Sub-task", "Defect Task", "Bug"]);
    expect(r.conflicts).toEqual([]);
  });
  it("with no organisation defect list at all, an admin's saved defect types are used (and say so)", () => {
    const r = resolve(stored({ defect_type: ["Incident"] }), { ...ORG, defect: [] });
    expect(r.effective.defect_type).toEqual(["Incident"]);
    expect(r.sources.defect_type).toBe("admin");
  });
  it("loadOrgTypes reads exactly the four organisation settings, merges defect + bug, and tolerates a bad value", async () => {
    settings["performance.defect_issue_type_names"] = ["Defect", " Defect Task "];
    settings["performance.bug_issue_type_names"] = ["Bug", "Defect"];
    settings["performance.digest.project.test_issue_types"] = ["Test Execution", "Test"];
    settings["performance.digest.project.container_issue_types"] = "not a list";
    expect(await m.loadOrgTypes()).toEqual({ defect: ["Defect", "Defect Task", "Bug"], test: ["Test Execution", "Test"], container: [] });
    expect(calls.filter((c) => c.startsWith("get:")).sort()).toEqual(["get:performance.bug_issue_type_names", "get:performance.defect_issue_type_names", "get:performance.digest.project.container_issue_types", "get:performance.digest.project.test_issue_types"]);
  });
});

describe("conflicts are shown and not applied", () => {
  it("a defect type the organisation does not list is a conflict and never counts", () => {
    const r = resolve(stored({ defect_type: ["Story"] }));
    expect(r.conflicts).toHaveLength(1);
    expect(r.conflicts[0]).toMatchObject({ kind: "defect_type", value: "Story", reason: "not_org_defect_type" });
    expect(r.conflicts[0].message).toMatch(/Settings → General/);
    expect(m.mapped(r.effective, "defect_type", "Story")).toBe(false);
    expect(m.mapped(r.effective, "defect_type", "Bug")).toBe(true);
  });
  it("test roles are only assignable to the organisation's test issue types", () => {
    const r = resolve(stored({ test_type: ["Test"], test_execution_type: ["Test Execution", "Sub Test Execution", "Story", "Test Plan"] }));
    expect(r.effective.test_type).toEqual(["Test"]);
    expect(r.effective.test_execution_type).toEqual(["Test Execution", "Sub Test Execution"]);
    expect(r.conflicts.map((c) => `${c.kind}:${c.value}:${c.reason}`).sort()).toEqual(["test_execution_type:Story:not_org_test_type", "test_execution_type:Test Plan:not_org_test_type"]);
  });
  it("a release tracker role is only assignable to an organisation container type", () => {
    expect(resolve(stored({ release_tracker_type: ["Release Tracker"] })).conflicts).toEqual([]);
    expect(resolve(stored({ release_tracker_type: ["Story"] })).conflicts[0]).toMatchObject({ reason: "not_org_container_type" });
  });
  it("saving a contradicting mapping is refused with the reason and writes nothing", async () => {
    settings["performance.defect_issue_type_names"] = ORG.defect.slice(0, 3);
    settings["performance.bug_issue_type_names"] = ["Bug"];
    settings["performance.digest.project.test_issue_types"] = ORG.test;
    settings["performance.digest.project.container_issue_types"] = ORG.container;
    for (const [kind, value, text] of [["defect_type", "Story", /not an organisation defect type/], ["defect_type", "Bug", /already a defect type/], ["requirement_type", "Epic", /container type/], ["test_execution_type", "Story", /not an organisation test issue type/]] as const) {
      const err = await createMapping(1, kind, value).catch((e) => e);
      expect(err, `${kind}:${value}`).toBeInstanceOf(MappingError);
      expect((err as InstanceType<typeof MappingError>).status).toBe(409);
      expect((err as Error).message).toMatch(text);
    }
    expect(calls).not.toContain("TRANSACTION");
    expect(calls).not.toContain("mapping.create");
  });
});

describe("containers are never requirements or test evidence", () => {
  it("Epic, Test Plan, Test Set, Release Tracker and Idea cannot be requirements", () => {
    for (const t of ORG.container) {
      const r = resolve(stored({ requirement_type: [t] }));
      expect(r.effective.requirement_type, t).toEqual([]);
      expect(r.conflicts[0], t).toMatchObject({ kind: "requirement_type", reason: "container_as_requirement" });
    }
  });
  it("a test or defect type cannot also be a requirement", () => {
    expect(resolve(stored({ requirement_type: ["Test Execution"] })).conflicts[0].reason).toBe("test_as_requirement");
    expect(resolve(stored({ requirement_type: ["Bug"] })).conflicts[0].reason).toBe("defect_as_requirement");
  });
});

describe("requirement denominators", () => {
  const eligible = (types: string[], req: string[]) => types.filter((t) => m.mapped(resolve(stored({ requirement_type: req })).effective, "requirement_type", t));
  const ITEM_TYPES = ["Story", "Story", "Task", "Task", "Task", "Epic", "Test Plan", "Release Tracker", "Bug"];
  it("Story only: containers, tasks and defects stay out of the denominator", () => {
    expect(eligible(ITEM_TYPES, ["Story"])).toEqual(["Story", "Story"]);
  });
  it("Task is unmapped initially and does not enter the denominator until an admin maps it", () => {
    expect(eligible(ITEM_TYPES, [])).toEqual([]);
    expect(eligible(ITEM_TYPES, ["Story", "Task"])).toHaveLength(5);
  });
  it("a rejected container never inflates the denominator even if it was saved earlier", () => {
    expect(eligible(ITEM_TYPES, ["Story", "Epic", "Test Plan"])).toEqual(["Story", "Story"]);
  });
});

describe("a configured type proves nothing about outcomes", () => {
  const facts = (typeName: string, statusCategory: string | null, resolution: string | null) => ({ key: `${typeName}-1`, typeName, statusName: statusCategory ? "Done" : null, statusCategory, resolution, resolutionDate: null as Date | null, statusExcluded: false });
  const subject = facts("Story", "done", "Done");
  const eff = () => resolve(stored({ test_type: ["Test"], test_execution_type: ["Test Execution", "Sub Test Execution"], link_tests: ["Test"] })).effective;
  const link = { fromKey: "x", toKey: "y", linkType: "Test" };
  it("Test Execution and Sub Test Execution are execution evidence, but Done with no known resolution stays Unknown", () => {
    for (const t of ["Test Execution", "Sub Test Execution"]) {
      const r = deriveRef(link, facts(t, "done", null), subject, eff());
      expect(r).toMatchObject({ ok: true, evidenceKind: "test_execution", state: "unknown" });
    }
  });
  it("only a Done execution with a real resolution counts as completed activity (still not 'passed')", () => {
    expect(deriveRef(link, facts("Test Execution", "done", "Done"), subject, eff())).toMatchObject({ ok: true, state: "executed" });
    expect(deriveRef(link, facts("Test Execution", "done", "Won't Do"), subject, eff())).toMatchObject({ ok: true, state: "cancelled" });
  });
  it("a test case has no execution state at all", () => {
    expect(deriveRef(link, facts("Test", "done", "Done"), subject, eff())).toMatchObject({ ok: true, evidenceKind: "test_case", state: "unknown" });
  });
  it("a container on either end gives no evidence, even if someone once saved it as an execution type", () => {
    const e = resolve(stored({ test_execution_type: ["Test Execution", "Test Plan"], link_tests: ["Test"] })).effective;
    expect(e.test_execution_type).toEqual(["Test Execution"]);
    expect(deriveRef(link, facts("Test Plan", "done", "Done"), subject, e)).toEqual({ ok: false, skip: "not_test" });
  });
  it("a defect type never produces an escape: escapes stay unevidenced without an incident link mapping and human classification", () => {
    const e = resolve().effective;
    expect(m.mapped(e, "defect_type", "Defect")).toBe(true);
    expect(m.mappingGaps(e).escapes).toMatch(/production impact cannot be evidenced/);
  });
});

describe("no side effects and no feature activation", () => {
  it("loading the mappings reads settings and the mapping table and never writes or touches a quality switch", async () => {
    db.stored = [{ kind: "requirement_type", value: "Story" }];
    settings["performance.defect_issue_type_names"] = ["Defect"];
    const eff = await m.loadMappings();
    expect(eff.requirement_type).toEqual(["Story"]);
    expect(eff.defect_type).toEqual(["Defect"]);
    expect(calls).not.toContain("SET");
    expect(calls).not.toContain("mapping.create");
    expect(calls.filter((c) => c.startsWith("get:quality."))).toEqual([]);
  });
});

describe("restricted viewers", () => {
  it("get none of the organisation type lists or conflicts; unrestricted viewers get all of it", () => {
    const state = resolve(stored({ defect_type: ["Story"] }));
    const hidden = m.visibleOrgState(state, true);
    expect(hidden.org).toEqual({ defect: [], test: [], container: [] });
    expect(hidden.conflicts).toEqual([]);
    const shown = m.visibleOrgState(state, false);
    expect(shown.org).toEqual(ORG);
    expect(shown.conflicts).toHaveLength(1);
  });
});
