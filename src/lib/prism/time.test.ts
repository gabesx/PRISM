import { describe, expect, it } from "vitest";
import { timeAgo } from "./time";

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
