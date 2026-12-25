import { describe, expect, it } from "vitest";
import { csvCell, toCsv } from "./export";
import type { PrListItem } from "./list";

const item = (over: Partial<PrListItem> = {}): PrListItem => ({
  id: 1, repositoryId: 1, repository: "allofresh/alpha", number: 7, title: "T", state: "open", isDraft: false, authorLogin: "alice", authorType: "User", reviewState: "none", reviewDecision: null, checkState: null, checkTotal: null, checkPartial: false,
  commentCount: null, labels: [], assignees: [], executorName: null, requestedReviewers: [], requestedTeams: [], createdAt: "2026-11-07T12:00:00.000Z", updatedAt: "2026-11-08T11:00:00.000Z", closedAt: null, mergedAt: null, headRef: "f", baseRef: "main", unseen: false, ...over,
});

describe("csvCell", () => {
  it("turns what a spreadsheet would run as a formula into plain text", () => {
    for (const v of ["=1+1", "+1", "-1", "@SUM(A1)", " =1", "\t=1", "\n=1", "\u0000=1", "\uff1d1+1", '=HYPERLINK("x")']) expect(csvCell(v).replace(/^"/, "").startsWith("'"), JSON.stringify(v)).toBe(true);
  });
  it("leaves ordinary text and numbers alone, and quotes separators, quotes and line breaks", () => {
    expect([csvCell("fix a=b"), csvCell(5), csvCell(null), csvCell("feature/x-1")]).toEqual(["fix a=b", "5", "", "feature/x-1"]);
    expect(csvCell('say "hi", then\nstop')).toBe('"say ""hi"", then\nstop"');
  });
});
describe("toCsv", () => {
  it("protects every column that people on GitHub can write", () => {
    const bad = "=cmd";
    const csv = toCsv([item({ title: bad, headRef: bad, baseRef: bad, authorLogin: bad, executorName: bad, labels: [{ name: bad, color: null }], assignees: [bad], requestedReviewers: [bad], requestedTeams: [bad] })], 1);
    expect(csv).not.toMatch(/(^|,)"?=cmd/m);
    expect(csv.match(/'=cmd/g)).toHaveLength(9);
  });
  it("says in the file when it was cut off, and only then", () => {
    expect(toCsv([item()], 1)).not.toContain("Cut off");
    expect(toCsv([item()], 9000).trimEnd().split("\r\n").at(-1)).toContain("first 1 of 9000");
  });
});
