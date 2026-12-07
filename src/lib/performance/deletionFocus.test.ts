import { describe, expect, it } from "vitest";
import { parseFocus } from "./deletionReconcile";

describe("parseFocus (performance.deleted_issue_reconcile_focus)", () => {
  it("normalises project keys to upper case and removes duplicates", () => {
    expect(parseFocus({ projects: ["od", "OPK", "Od", "growpay"] })?.projects).toEqual(["OD", "OPK", "GROWPAY"]);
  });

  it("accepts the six focus projects with thresholds, clamping numbers into a safe range", () => {
    const f = parseFocus({ projects: ["OD", "OPK", "OPUS", "CSE", "FIN", "GROWPAY"], autoConfirm: true, confirmAfterHours: 1, recheckMissingAfterHours: -5, maxNewMissingPerRun: 1e9, maxNewDeleted: 0, batchSize: 500 });
    expect(f).toEqual({
      projects: ["OD", "OPK", "OPUS", "CSE", "FIN", "GROWPAY"],
      autoConfirm: true,
      confirmAfterHours: 1,
      recheckMissingAfterHours: 0,
      maxNewMissingPerRun: 100_000,
      maxNewDeleted: 1,
      batchSize: 100,
    });
  });

  it("leaves unspecified thresholds undefined (the job's own defaults apply) and ignores values of the wrong type", () => {
    const f = parseFocus({ projects: ["OD"], autoConfirm: "yes", confirmAfterHours: "1", batchSize: NaN });
    expect(f).toEqual({ projects: ["OD"], autoConfirm: undefined, confirmAfterHours: undefined, recheckMissingAfterHours: undefined, maxNewMissingPerRun: undefined, maxNewDeleted: undefined, batchSize: undefined });
  });

  it("rejects anything that is not a non-empty list of plain project keys (nothing is half-applied)", () => {
    for (const bad of [null, undefined, "OD", 7, [], {}, { projects: [] }, { projects: "OD" }, { projects: [1] }, { projects: ["O D"] }, { projects: ["OD-1"] }, { projects: ["1OD"] }, { projects: ["OD'; drop table x;--"] }, { projects: Array.from({ length: 51 }, (_, i) => `P${i}`) }]) {
      expect(parseFocus(bad)).toBeNull();
    }
  });
});
