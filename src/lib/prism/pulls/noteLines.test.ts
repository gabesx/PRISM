import { describe, expect, it } from "vitest";
import { parsePatch } from "./diff";
import { lineKey, placeNotes } from "./noteLines";
import type { NoteThread } from "./notes";

const P = "@@ -1,3 +1,3 @@\n keep\n-old\n+new\n tail";
const thread = (id: number, side: "L" | "R", line: number, commitSha: string | null = null): NoteThread => ({ id, parentId: null, mentions: [], location: { path: "a.ts", line, side, commitSha }, author: null, body: "x", createdAt: "", editedAt: null, deleted: false, mine: false, resolved: null, replies: [] });

describe("lineKey", () => {
  it("is L<old> for a removed line and R<new> for an added or unchanged line, and null for headers", () => {
    const keys = parsePatch(P).lines.map(lineKey);
    expect(keys).toEqual([null, "R1", "L2", "R2", "R3"]);
  });
});

describe("placeNotes", () => {
  const lines = parsePatch(P).lines;
  it("puts a comment under the line it names, on the side it names", () => {
    const r = placeNotes(lines, [thread(1, "L", 2), thread(2, "R", 2), thread(3, "R", 1)], "abc");
    expect([...r.byKey.keys()].sort()).toEqual(["L2", "R1", "R2"]);
    expect(r.byKey.get("L2")!.map((t) => t.id)).toEqual([1]);
    expect(r.byKey.get("R2")!.map((t) => t.id)).toEqual([2]);
    expect(r.notPlaced).toEqual([]);
  });
  it("keeps the given order for comments on the same line", () => {
    const r = placeNotes(lines, [thread(1, "R", 2), thread(2, "R", 2)], "abc");
    expect(r.byKey.get("R2")!.map((t) => t.id)).toEqual([1, 2]);
  });
  it("never guesses: a line that is not in the diff, or the wrong side of a line, is not placed", () => {
    const r = placeNotes(lines, [thread(1, "R", 99), thread(2, "L", 3), thread(3, "L", 1)], "abc"); // R2 is added, so L2 exists but L3 / L1 (a kept line) do not
    expect(r.byKey.size).toBe(0);
    expect(r.notPlaced.map((t) => t.id)).toEqual([1, 2, 3]);
  });
  it("places nothing without a diff (binary, withheld or too large), so every comment is listed under its file", () => {
    expect(placeNotes([], [thread(1, "R", 1)], "abc").notPlaced).toHaveLength(1);
  });
  it("does not put a comment written on an earlier commit on the line that has its number now; an unknown commit is given the benefit of the doubt", () => {
    const r = placeNotes(lines, [thread(1, "R", 2, "old"), thread(2, "R", 2, "abc"), thread(3, "R", 2)], "abc");
    expect(r.byKey.get("R2")!.map((t) => t.id)).toEqual([2, 3]);
    expect(r.notPlaced.map((t) => t.id)).toEqual([1]);
    expect(placeNotes(lines, [thread(1, "R", 2, "old")], null).notPlaced).toEqual([]);
  });
});
