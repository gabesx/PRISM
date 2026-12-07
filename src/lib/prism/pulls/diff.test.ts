import { describe, expect, it } from "vitest";
import type { Thread } from "./conversation";
import { buildTree, fileAnchor, languageForPath, MAX_DIFF_LINES, normaliseStatus, parsePatch, placeThreads, toSplitRows } from "./diff";
import { filesQuery, matchesFile, parseFilesParams } from "./filesParams";

const PATCH = ["@@ -1,4 +1,5 @@ function a() {", " keep1", "-old2", "+new2", "+new2b", " keep3", " keep4"].join("\n");

describe("parsePatch", () => {
  it("numbers old and new lines separately, per hunk, and marks the kind of every line", () => {
    const p = parsePatch(PATCH);
    expect(p).toMatchObject({ truncated: false, malformed: false });
    expect(p.lines.map((l) => [l.kind, l.oldNo, l.newNo, l.text])).toEqual([
      ["hunk", null, null, "@@ -1,4 +1,5 @@ function a() {"],
      ["ctx", 1, 1, "keep1"],
      ["del", 2, null, "old2"],
      ["add", null, 2, "new2"],
      ["add", null, 3, "new2b"],
      ["ctx", 3, 4, "keep3"],
      ["ctx", 4, 5, "keep4"],
    ]);
  });
  it("restarts the numbering at each hunk header, including the one-line form without a count", () => {
    const p = parsePatch(["@@ -1 +1 @@", "-a", "+b", "@@ -10,2 +20,2 @@", " x", "-y", "+z"].join("\n"));
    expect(p.lines.filter((l) => l.kind !== "hunk").map((l) => [l.oldNo, l.newNo])).toEqual([[1, null], [null, 1], [10, 20], [11, null], [null, 21]]);
  });
  it("keeps the 'no newline at end of file' marker as a note, without a number", () => {
    const p = parsePatch(["@@ -1 +1 @@", "-a", "\\ No newline at end of file", "+b"].join("\n"));
    expect(p.lines[2]).toEqual({ kind: "note", oldNo: null, newNo: null, text: "No newline at end of file" });
    expect(p.lines[3]).toMatchObject({ kind: "add", newNo: 1 });
  });
  it("treats an empty line inside a hunk as an empty context line, and ignores CR line endings", () => {
    const p = parsePatch("@@ -1,3 +1,3 @@\r\n a\r\n\r\n c\r\n");
    expect(p.lines.map((l) => l.text)).toEqual(["@@ -1,3 +1,3 @@", "a", "", "c"]);
  });
  it("a line that looks like a hunk header inside a hunk is content (it carries a +/-/space prefix)", () => {
    const p = parsePatch(["@@ -1,2 +1,2 @@", "-@@ -5 +5 @@", "+@@ -6 +6 @@", " z"].join("\n"));
    expect(p.lines.map((l) => l.kind)).toEqual(["hunk", "del", "add", "ctx"]);
  });
  it("flags text before any hunk and unknown line prefixes instead of guessing", () => {
    expect(parsePatch("diff --git a/x b/x\n@@ -1 +1 @@\n-a\n+b").malformed).toBe(true);
    expect(parsePatch("@@ -1,2 +1,2 @@\n a\n?weird").malformed).toBe(true);
  });
  it("returns nothing for no patch, and bounds the work for a huge one", () => {
    expect(parsePatch(null)).toEqual({ lines: [], truncated: false, malformed: false });
    expect(parsePatch("")).toEqual({ lines: [], truncated: false, malformed: false });
    const big = `@@ -1,${MAX_DIFF_LINES + 50} +1,${MAX_DIFF_LINES + 50} @@\n` + Array.from({ length: MAX_DIFF_LINES + 50 }, (_, i) => ` l${i}`).join("\n");
    const p = parsePatch(big);
    expect(p.truncated).toBe(true);
    expect(p.lines).toHaveLength(MAX_DIFF_LINES);
  });
  it("cuts a very long line", () => {
    expect(parsePatch(`@@ -1 +1 @@\n+${"x".repeat(5000)}`).lines[1].text).toHaveLength(2000);
  });
});

describe("toSplitRows", () => {
  it("pairs a run of removals with the run of additions that follows, and leaves the shorter side blank", () => {
    const rows = toSplitRows(parsePatch(PATCH).lines);
    expect(rows.map((r) => [r.hunk ? "hunk" : r.left?.text ?? null, r.right?.text ?? null])).toEqual([["hunk", null], ["keep1", "keep1"], ["old2", "new2"], [null, "new2b"], ["keep3", "keep3"], ["keep4", "keep4"]]);
  });
  it("keeps the unified position of BOTH lines of a paired row, so a thread on either side can find its row", () => {
    const rows = toSplitRows(parsePatch(PATCH).lines); // 0 hunk, 1 ctx, 2 del, 3 add, 4 add, 5 ctx, 6 ctx
    expect(rows.map((r) => [r.leftIndex, r.rightIndex])).toEqual([[0, 0], [1, 1], [2, 3], [null, 4], [5, 5], [6, 6]]);
  });
  it("shows a pure addition or pure deletion on one side only, and keeps an index into the unified list", () => {
    const lines = parsePatch(["@@ -1,2 +0,0 @@", "-a", "-b"].join("\n")).lines;
    const rows = toSplitRows(lines);
    expect(rows.slice(1).map((r) => [r.left?.text, r.right])).toEqual([["a", null], ["b", null]]);
    expect(rows.slice(1).map((r) => [r.leftIndex, r.rightIndex])).toEqual([[1, null], [2, null]]);
  });
});

const thread = (over: Partial<Thread["location"]> = {}, id = "1"): Thread => ({
  rootId: id, diffHunk: null,
  location: { path: "a.ts", line: 3, originalLine: 3, startLine: null, side: "RIGHT", commitSha: "x", originalCommitSha: "x", outdated: false, ...over },
  comments: [{ githubId: id, author: { login: "e", isBot: false }, body: "hi", deleted: false, createdAt: "2026-11-01T00:00:00.000Z", diffHunk: null, location: { path: "a.ts", line: 3, originalLine: 3, startLine: null, side: "RIGHT", commitSha: "x", originalCommitSha: "x", outdated: false } }],
});

describe("placeThreads: a thread is attached only where GitHub says it is, never to a guessed line", () => {
  const lines = parsePatch(PATCH).lines; // indexes: 0 hunk, 1 keep1(1/1), 2 old2(del 2), 3 new2(add 2), 4 new2b(add 3), 5 keep3(3/4), 6 keep4(4/5)
  it("puts a RIGHT comment on the line with that new number and a LEFT comment on the line with that old number", () => {
    const p = placeThreads(lines, [thread({ line: 3, side: "RIGHT" }, "r"), thread({ line: 2, side: "LEFT" }, "l")]);
    expect(p.byLine.get(4)?.map((t) => t.rootId)).toEqual(["r"]); // new line 3 is "new2b", not the old line 3
    expect(p.byLine.get(2)?.map((t) => t.rootId)).toEqual(["l"]);
    expect(p.notPlaced).toEqual([]);
  });
  it("a RIGHT comment never lands on a removed line, and a LEFT comment never on an added one", () => {
    const p = placeThreads(lines, [thread({ line: 2, side: "RIGHT" }, "r2"), thread({ line: 2, side: "LEFT" }, "l2")]);
    expect(p.byLine.get(3)?.map((t) => t.rootId)).toEqual(["r2"]); // new line 2 = add
    expect(p.byLine.get(2)?.map((t) => t.rootId)).toEqual(["l2"]); // old line 2 = del
    expect(placeThreads(lines, [thread({ line: 3, side: "LEFT" })]).byLine.get(4)).toBeUndefined(); // old line 3 is keep3 (index 5), not the added line at index 4
    expect(placeThreads(lines, [thread({ line: 3, side: "LEFT" })]).byLine.get(5)).toHaveLength(1);
  });
  it("lists outdated threads, threads without a line or side, lines outside the shown hunks, and threads on a file without a diff, each with its reason", () => {
    const p = placeThreads(lines, [thread({ outdated: true, line: null }, "o"), thread({ line: null }, "n"), thread({ side: null }, "s"), thread({ line: 999 }, "x"), thread({ outdated: true, line: 3 }, "o2")]);
    expect(p.byLine.size).toBe(0);
    expect(p.notPlaced.map((n) => [n.thread.rootId, n.reason])).toEqual([["o", "outdated"], ["n", "no_line"], ["s", "no_line"], ["x", "not_in_diff"], ["o2", "outdated"]]);
    expect(placeThreads([], [thread()]).notPlaced[0].reason).toBe("no_diff");
  });
  it("keeps several threads on one line in the given order", () => {
    const p = placeThreads(lines, [thread({}, "a"), thread({}, "b")]);
    expect(p.byLine.get(4)?.map((t) => t.rootId)).toEqual(["a", "b"]);
  });
});

describe("helpers", () => {
  it("fileAnchor is stable, URL-safe and distinguishes paths (also ones that differ only in case or a separator)", () => {
    expect(fileAnchor("src/a.ts")).toBe(fileAnchor("src/a.ts"));
    const set = new Set(["src/a.ts", "src/A.ts", "src/a.tsx", "src_a.ts", "src/a/ts", "a.ts", "", "x y", "../../etc/passwd"].map(fileAnchor));
    expect(set.size).toBe(9);
    for (const a of set) expect(a).toMatch(/^diff-[0-9a-f]{1,14}$/);
  });
  it("picks a language by extension only, and none for unknown files", () => {
    expect(languageForPath("src/a.tsx")).toBe("typescript");
    expect(languageForPath("Dockerfile")).toBe("dockerfile");
    expect(languageForPath("deploy/dockerfile")).toBe("dockerfile");
    expect(languageForPath("README")).toBeNull();
    expect(languageForPath(".gitignore")).toBeNull();
    expect(languageForPath("a.unknownext")).toBeNull();
  });
  it("normalises an unknown status to 'changed'", () => {
    expect(normaliseStatus("added")).toBe("added");
    expect(normaliseStatus("weird")).toBe("changed");
    expect(normaliseStatus(undefined)).toBe("changed");
  });
  it("builds a tree: directories first, folded single-child chains, files alphabetical", () => {
    const t = buildTree(["src/lib/a.ts", "src/lib/b.ts", "src/x/deep/er/c.ts", "README.md", "src/z.ts"].map((path) => ({ path, anchor: fileAnchor(path) })));
    expect(t.map((n) => n.name)).toEqual(["src", "README.md"]);
    const src = t[0];
    expect(src.children.map((n) => n.name)).toEqual(["lib", "x/deep/er", "z.ts"]);
    expect(src.children[0].children.map((n) => n.name)).toEqual(["a.ts", "b.ts"]);
  });
  it("copes with a file and a directory of the same name", () => {
    const t = buildTree([{ path: "a", anchor: "diff-1" }, { path: "a/b", anchor: "diff-2" }]);
    expect(t).toHaveLength(2);
  });
});

describe("parseFilesParams", () => {
  it("accepts good values and defaults everything else; show must be a file anchor", () => {
    expect(parseFilesParams(new URLSearchParams("view=split&q=src&status=added&show=diff-abc123&show=nope&show=%3Cscript%3E"))).toEqual({ view: "split", q: "src", status: "added", show: ["diff-abc123"] });
    expect(parseFilesParams({ view: "javascript:x", status: "../x", q: "x".repeat(500) })).toMatchObject({ view: "unified", status: "all" });
    expect(parseFilesParams({ q: "x".repeat(500) }).q).toHaveLength(200);
    expect(parseFilesParams({ show: Array.from({ length: 50 }, () => "diff-1") }).show).toHaveLength(20);
  });
  it("builds link queries from validated values only", () => {
    const p = parseFilesParams(new URLSearchParams("view=split&q=a b&show=diff-1"));
    expect(filesQuery("list", p)).toBe("from=list&view=split&q=a+b&show=diff-1");
    expect(filesQuery("list", p, { view: "unified", q: "" , show: []})).toBe("from=list");
  });
  it("matches file names case-insensitively, including the previous name of a rename", () => {
    expect(matchesFile("src/Foo.ts", null, "foo")).toBe(true);
    expect(matchesFile("src/bar.ts", "old/Foo.ts", "foo")).toBe(true);
    expect(matchesFile("src/bar.ts", null, "foo")).toBe(false);
    expect(matchesFile("src/bar.ts", null, "  ")).toBe(true);
  });
});
