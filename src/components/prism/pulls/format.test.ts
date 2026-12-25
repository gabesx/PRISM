import { describe, expect, it } from "vitest";
import { checkLabel, REVIEW_LABEL, stateLabel } from "./format";

describe("labels", () => {
  it("names the state, draft only while open", () => {
    expect(stateLabel("open", false)).toBe("Open");
    expect(stateLabel("open", true)).toBe("Draft");
    expect(stateLabel("merged", true)).toBe("Merged");
    expect(stateLabel("closed", false)).toBe("Closed");
  });
  it("never shows a pending, unknown or missing check result as passed", () => {
    expect(checkLabel("success", 3, false)).toEqual({ label: "Checks passed (3)", tone: "good" });
    expect(checkLabel("failure", 2, false).tone).toBe("bad");
    expect(checkLabel("error", null, false).tone).toBe("bad");
    expect(checkLabel("pending", 4, false).tone).toBe("wait");
    expect(checkLabel("expected", null, false).tone).toBe("wait");
    expect(checkLabel("none", null, false)).toEqual({ label: "No checks reported", tone: "none" });
    expect(checkLabel(null, null, false).tone).toBe("none");
    expect(checkLabel("anything-else", 1, false).tone).toBe("none");
    expect(checkLabel("success", 100, true).label).toBe("Checks passed (100+)"); // more exist than were read
  });
  it("has wording for every review state", () => {
    for (const s of ["approved", "changes_requested", "commented", "none"]) expect(REVIEW_LABEL[s]).toBeTruthy();
  });
});
