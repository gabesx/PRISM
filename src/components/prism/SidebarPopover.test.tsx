import { describe, expect, it } from "vitest";
import { leavesPanel } from "./SidebarPopover";

describe("leavesPanel", () => {
  const panel = "panel";
  const stops = ["first", "middle", "last"];
  it("is true only at the two ends of the panel", () => {
    expect(leavesPanel(false, "last", panel, stops)).toBe(true);
    expect(leavesPanel(true, "first", panel, stops)).toBe(true);
    expect(leavesPanel(true, panel, panel, stops)).toBe(true);
    expect(leavesPanel(false, panel, panel, stops)).toBe(false);
    expect(leavesPanel(false, "middle", panel, stops)).toBe(false);
    expect(leavesPanel(true, "middle", panel, stops)).toBe(false);
  });
  it("leaves at once when there is nothing to stop at", () => {
    expect(leavesPanel(false, panel, panel, [])).toBe(true);
    expect(leavesPanel(true, panel, panel, [])).toBe(true);
  });
});
