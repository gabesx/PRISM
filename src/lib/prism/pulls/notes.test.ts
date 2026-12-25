import { describe, expect, it } from "vitest";
import { MAX_NOTE_LENGTH, checkLocation, checkNoteBody } from "./notes";

describe("checkNoteBody", () => {
  it("trims, normalises line endings and accepts normal text", () => {
    expect(checkNoteBody("  hello\r\nworld  ")).toEqual({ ok: true, body: "hello\nworld" });
  });
  it("refuses empty, blank and non-string input", () => {
    for (const v of ["", "   \n ", null, undefined, 5, {}, ["a"]]) expect(checkNoteBody(v), String(v)).toMatchObject({ ok: false });
  });
  it("accepts exactly the limit and refuses one more", () => {
    expect(checkNoteBody("a".repeat(MAX_NOTE_LENGTH)).ok).toBe(true);
    expect(checkNoteBody("a".repeat(MAX_NOTE_LENGTH + 1))).toMatchObject({ ok: false });
  });
});

describe("checkLocation", () => {
  it("accepts a file, a positive line and a side L or R", () => {
    expect(checkLocation({ path: "src/a.ts", line: 12, side: "R" })).toEqual({ ok: true, location: { path: "src/a.ts", line: 12, side: "R", commitSha: null } });
    expect(checkLocation({ path: "a b/ünï.ts", line: 1, side: "L", extra: "ignored" })).toMatchObject({ ok: true, location: { side: "L" } });
  });
  it("refuses anything else", () => {
    const bad: unknown[] = [null, undefined, "x", 5, [], {}, { path: "", line: 1, side: "R" }, { path: "a", line: 0, side: "R" }, { path: "a", line: -3, side: "R" }, { path: "a", line: 1.5, side: "R" }, { path: "a", line: "1", side: "R" }, { path: "a", line: 1, side: "X" }, { path: "a", line: 1, side: "RIGHT" }, { path: "a", line: 1 }, { path: 7, line: 1, side: "R" }, { path: "a\nb", line: 1, side: "R" }, { path: "a\u0000b", line: 1, side: "R" }, { path: "a".repeat(1025), line: 1, side: "R" }, { path: "a", line: 10_000_001, side: "R" }];
    for (const v of bad) expect(checkLocation(v), JSON.stringify(v)).toMatchObject({ ok: false });
  });
  it("keeps the commit the writer was looking at, and refuses one that is not a commit id", () => {
    const sha = "a1".repeat(20);
    expect(checkLocation({ path: "a", line: 1, side: "R", commitSha: sha })).toMatchObject({ ok: true, location: { commitSha: sha } });
    for (const commitSha of ["", "abc", 7, "g".repeat(40), "a".repeat(65), {}]) expect(checkLocation({ path: "a", line: 1, side: "R", commitSha }), String(commitSha)).toMatchObject({ ok: false });
  });
});
