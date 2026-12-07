import { describe, expect, it } from "vitest";
import { checkLabel, REVIEW_LABEL, stateLabel, timeAgo } from "./format";

const NOW = Date.parse("2026-11-08T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("timeAgo", () => {
  it("speaks in the largest sensible unit", () => {
    expect(timeAgo(ago(10_000), NOW)).toBe("just now");
    expect(timeAgo(ago(60_000), NOW)).toBe("1 minute ago");
    expect(timeAgo(ago(5 * 60_000), NOW)).toBe("5 minutes ago");
    expect(timeAgo(ago(3 * 3_600_000), NOW)).toBe("3 hours ago");
    expect(timeAgo(ago(2 * 86_400_000), NOW)).toBe("2 days ago");
    expect(timeAgo(ago(90 * 86_400_000), NOW)).toBe("3 months ago");
    expect(timeAgo(ago(800 * 86_400_000), NOW)).toBe("2 years ago");
  });
  it("is empty for nothing or nonsense, and never negative for a future time", () => {
    expect(timeAgo(null, NOW)).toBe("");
    expect(timeAgo("not a date", NOW)).toBe("");
    expect(timeAgo(new Date(NOW + 5000).toISOString(), NOW)).toBe("just now");
  });
});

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
