import { describe, expect, it } from "vitest";
import { NO_TRIBE, coverageNotes, type TribeCoverage } from "./workloadTribes";

const cov = (over: Partial<TribeCoverage> = {}): TribeCoverage => ({ visiblePeople: 208, withTribe: 5, withoutTribe: 203, restricted: false, selectedPeople: 208, selectedWithoutProfile: 190, selectedWithoutIssues: 0, ...over });

describe("coverageNotes", () => {
  it("says how many people have no tribe and that they are only in All tribes", () => {
    const n = coverageNotes(cov(), "");
    expect(n.some((x) => x.includes("203 of 208 people (98%) have no tribe") && x.includes("are in All tribes"))).toBe(true);
    expect(coverageNotes(cov(), "Commerce").some((x) => x.includes("not in any tribe's figures") && !x.includes("are in All tribes"))).toBe(true);
  });
  it("describes the No tribe view as that group", () => {
    expect(coverageNotes(cov(), NO_TRIBE).some((x) => x.startsWith("Showing the 203 people with no tribe"))).toBe(true);
  });
  it("labels a restricted view without naming anyone or counting beyond it", () => {
    const n = coverageNotes(cov({ restricted: true, visiblePeople: 12, withTribe: 12, withoutTribe: 0, selectedPeople: 12, selectedWithoutProfile: 0 }), "");
    expect(n).toEqual(["Your access shows 12 people. Figures cover only them, not the whole organisation."]);
  });
  it("says how many members have no assigned issue, and that they still count at full headcount", () => {
    const n = coverageNotes(cov({ withoutTribe: 0, withTribe: 208, selectedWithoutProfile: 0, selectedWithoutIssues: 101 }), "", 2026);
    expect(n).toEqual(["101 people have no assigned issue in 2026. They still count as members, at full headcount, in man power and Workload %."]);
    expect(coverageNotes(cov({ withoutTribe: 0, withTribe: 208, selectedWithoutProfile: 0, selectedWithoutIssues: 1 }), "")[0]).toMatch(/^1 person has no assigned issue\./);
  });
  it("flags people without a workload profile, and says nothing when everything is covered", () => {
    expect(coverageNotes(cov({ withoutTribe: 0, withTribe: 208 }), "").some((x) => x.includes("190 of 208 people here have no workload profile"))).toBe(true);
    expect(coverageNotes(cov({ withoutTribe: 0, withTribe: 208, selectedWithoutProfile: 0 }), "")).toEqual([]);
    expect(coverageNotes(cov({ visiblePeople: 0, withTribe: 0, withoutTribe: 0, selectedPeople: 0, selectedWithoutProfile: 0 }), "")).toEqual([]);
  });
});
