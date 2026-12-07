import { describe, expect, it } from "vitest";
import { TEAM_COLUMNS } from "./route";

describe("TEAM_COLUMNS", () => {
  it("includes leave_days next to expected_points", () => {
    expect(TEAM_COLUMNS).toContain("leave_days");
    expect(TEAM_COLUMNS.indexOf("leave_days")).toBe(TEAM_COLUMNS.indexOf("expected_points") + 1);
  });
});
