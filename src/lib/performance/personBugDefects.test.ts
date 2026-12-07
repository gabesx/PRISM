import { describe, expect, it } from "vitest";
import {
  classifyAc,
  groupByParent,
  groupByService,
  splitByAc,
  type BugDefectItem,
} from "./personBugDefects";

const AC = ["ac-related"];
const NON_AC = ["non-ac-related"];

const items: BugDefectItem[] = [
  { kind: "bug", service: "Checkout", parentKey: "AF-100", parentSummary: "Cart epic", labels: ["ac-related"] },
  { kind: "defect", service: "Checkout", parentKey: "AF-100", parentSummary: "Cart epic", labels: ["NON-AC-RELATED"] },
  { kind: "bug", service: "Search", parentKey: null, labels: [] },
  { kind: "defect", service: null, parentKey: "AF-200", parentSummary: null, labels: ["ac-related", "other"] },
];

describe("classifyAc", () => {
  it("buckets by label sets, AC winning ties, else unlabelled", () => {
    expect(classifyAc(["ac-related"], AC, NON_AC)).toBe("ac");
    expect(classifyAc(["non-ac-related"], AC, NON_AC)).toBe("non_ac");
    expect(classifyAc(["ac-related", "non-ac-related"], AC, NON_AC)).toBe("ac");
    expect(classifyAc([], AC, NON_AC)).toBe("unlabelled");
    expect(classifyAc(undefined, AC, NON_AC)).toBe("unlabelled");
  });

  it("is case-insensitive", () => {
    expect(classifyAc(["NON-AC-RELATED"], AC, NON_AC)).toBe("non_ac");
  });
});

describe("splitByAc", () => {
  it("splits bugs/defects across ac / non_ac / unlabelled", () => {
    const s = splitByAc(items, AC, NON_AC);
    expect(s.ac).toEqual({ bugs: 1, defects: 1, total: 2 }); // item 1 (bug), item 4 (defect)
    expect(s.non_ac).toEqual({ bugs: 0, defects: 1, total: 1 }); // item 2
    expect(s.unlabelled).toEqual({ bugs: 1, defects: 0, total: 1 }); // item 3
  });
});

describe("groupByService", () => {
  it("groups by service with null → Unassigned sorted last", () => {
    const g = groupByService(items);
    expect(g[0]).toMatchObject({ label: "Checkout", bugs: 1, defects: 1, total: 2 });
    expect(g.at(-1)).toMatchObject({ label: "Unassigned", total: 1 });
  });
});

describe("groupByParent", () => {
  it("labels with summary + key, null → No epic sorted last", () => {
    const g = groupByParent(items);
    expect(g[0]).toMatchObject({ label: "Cart epic (AF-100)", total: 2 });
    expect(g.find((r) => r.label === "AF-200")).toMatchObject({ total: 1 });
    expect(g.at(-1)).toMatchObject({ label: "No epic", total: 1 });
  });
});
