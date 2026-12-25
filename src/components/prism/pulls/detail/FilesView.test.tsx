import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Thread } from "@/lib/prism/pulls/conversation";
import type { ChangedFile, FilesData } from "@/lib/prism/pulls/detail";
import { fileAnchor } from "@/lib/prism/pulls/diff";
import { parseFilesParams } from "@/lib/prism/pulls/filesParams";

vi.mock("next/link", () => ({ default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }));
const { default: FilesView } = await import("./FilesView");
const { planRender, LARGE_FILE_LINES, RENDER_BUDGET_LINES } = await import("./renderPlan");

const NOW = Date.parse("2026-11-08T12:00:00Z");
const file = (path: string, patch: string | null, over: Partial<ChangedFile> = {}): ChangedFile => ({ path, anchor: fileAnchor(path), previousPath: null, status: "modified", additions: 1, deletions: 1, patch, patchDropped: false, ...over });
const P = "@@ -1,3 +1,3 @@\n keep\n-old\n+new\n tail";
const thread = (over: Partial<Thread["location"]> = {}, body = "looks good"): Thread => ({
  rootId: "9", diffHunk: null,
  location: { path: "src/a.ts", line: 2, originalLine: 2, startLine: null, side: "RIGHT", commitSha: "x", originalCommitSha: "x", outdated: false, ...over },
  comments: [{ githubId: "9", author: { login: "eve", isBot: false }, body, deleted: false, createdAt: "2026-11-01T00:00:00.000Z", diffHunk: null, location: { path: "src/a.ts", line: 2, originalLine: 2, startLine: null, side: "RIGHT", commitSha: "x", originalCommitSha: "x", outdated: false } }],
});
const render = (files: ChangedFile[], threads: Thread[] = [], qs = "", complete = true) => {
  const data: FilesData = { list: { files, complete }, threads, headSha: "abc", cached: false };
  return renderToStaticMarkup(<FilesView id={5} data={data} params={parseFilesParams(new URLSearchParams(qs))} from="list" now={NOW} />);
};

describe("FilesView: reading", () => {
  it("shows the file tree, status, per-file and total stats, and old/new line numbers", () => {
    const html = render([file("src/a.ts", P), file("README.md", null, { status: "added", additions: 4, deletions: 0 })]);
    expect(html).toContain('aria-label="Changed files"');
    expect(html).toContain("2 files");
    expect(html).toContain("+5");
    expect(html).toContain("Added");
    expect(html).toContain('aria-label="old line 2"');
    expect(html).toContain('aria-label="new line 2"');
    expect(html).toContain(`href="#${fileAnchor("src/a.ts")}"`);
  });
  it("renders the side-by-side layout on request, with removed text on the left and added text on the right", () => {
    const html = render([file("src/a.ts", P)], [], "view=split");
    expect(html).toContain("Side-by-side diff");
    expect(html.indexOf("old")).toBeLessThan(html.indexOf("new"));
    expect(html).not.toContain("Unified diff");
  });
  it("highlights code by file type and leaves unknown types as plain text", () => {
    const ts = render([file("src/a.ts", "@@ -1 +1 @@\n+const x = 1;")]);
    expect(ts).toContain("hljs-keyword");
    const plain = render([file("notes.unknownext", "@@ -1 +1 @@\n+const x = 1;")]);
    expect(plain).not.toContain("hljs-keyword");
  });
  it("shows the status of renamed, deleted and new files, and the old name of a rename", () => {
    const html = render([file("new/name.ts", null, { status: "renamed", previousPath: "old/name.ts", additions: 0, deletions: 0 }), file("gone.ts", "@@ -1 +0,0 @@\n-bye", { status: "removed" })]);
    expect(html).toContain("old/name.ts");
    expect(html).toContain("Renamed without changes.");
    expect(html).toContain("Deleted");
  });
  it("explains a file without a text diff: binary, empty, dropped for size", () => {
    expect(render([file("logo.png", null, { additions: 0, deletions: 0 })])).toContain("No content changes");
    expect(render([file("logo.png", null, { additions: 10, deletions: 0 })])).toContain("a binary file, or a diff too large for GitHub");
    expect(render([file("big.json", null, { patchDropped: true })])).toContain("too large for PRISM");
  });
  it("says when the file list is incomplete and when there are no files or no match", () => {
    expect(render([file("a.ts", P)], [], "", false)).toContain("more files than PRISM reads");
    expect(render([], [])).toContain("lists no changed files");
    expect(render([file("a.ts", P)], [], "q=zzz")).toContain("No file matches this filter");
  });
  it("filters by name and by status, and reports how many of the total are shown", () => {
    const files = [file("src/a.ts", P), file("docs/b.md", P, { status: "added" })];
    const byName = render(files, [], "q=docs");
    expect(byName).toContain("1 file of 2");
    expect(byName).not.toContain("src/a.ts");
    expect(render(files, [], "status=added")).toContain("1 file of 2");
  });
});

describe("FilesView: review threads", () => {
  it("shows a thread directly under the line it belongs to", () => {
    const html = render([file("src/a.ts", P)], [thread({ line: 2, side: "RIGHT" })]);
    const lineAt = html.indexOf("new</span>");
    const threadAt = html.indexOf("looks good");
    const tailAt = html.indexOf("tail</span>");
    expect(lineAt).toBeGreaterThan(-1);
    expect(threadAt).toBeGreaterThan(lineAt);
    expect(threadAt).toBeLessThan(tailAt);
    expect(html).not.toContain("Comments not shown on a line");
  });
  it("in the side-by-side layout too: a thread on a removed line (left) and one on an added line (right) both appear, each under its row", () => {
    const left = thread({ line: 2, side: "LEFT" }, "about the removed line");
    left.rootId = "L1";
    left.comments[0].githubId = "L1";
    const right = thread({ line: 2, side: "RIGHT" }, "about the added line");
    right.rootId = "R1";
    right.comments[0].githubId = "R1";
    for (const qs of ["view=split", ""]) {
      const html = render([file("src/a.ts", P)], [left, right], qs);
      expect(html, qs).toContain("about the removed line");
      expect(html, qs).toContain("about the added line");
      expect(html, qs).not.toContain("Comments not shown on a line");
    }
  });
  it("never drops a thread whose file is not in the file list (reverted by a later push, beyond the files read, or without a path), even with no files at all or a filter on", () => {
    const gone = thread({ path: "src/reverted.ts", line: null, originalLine: 4, outdated: true }, "about a file that is no longer changed");
    gone.rootId = "G1";
    const nopath = thread({ path: null }, "comment without a path");
    nopath.rootId = "G2";
    for (const [files, qs] of [[[file("src/a.ts", P)], ""], [[], ""], [[file("src/a.ts", P)], "q=zzz"], [[file("src/a.ts", P)], "view=split"]] as const) {
      const html = render([...files], [gone, nopath], qs);
      expect(html, qs).toContain("about a file that is no longer changed");
      expect(html, qs).toContain("comment without a path");
      expect(html, qs).toContain("Comments on files that are not in this diff");
      expect(html, qs).toContain("src/reverted.ts:4");
    }
    expect(render([file("src/a.ts", P)], [thread()])).not.toContain("Comments on files that are not in this diff");
  });
  it("lists outdated and unplaceable threads for the file instead of attaching them to a guessed line", () => {
    const html = render([file("src/a.ts", P)], [thread({ outdated: true, line: null, originalLine: 7 }), thread({ line: 999 })]);
    expect(html).toContain("Comments not shown on a line");
    expect(html).toContain("Outdated: the code this comment was made on has changed");
    expect(html).toContain("(was line 7)");
    expect(html).toContain("This line is not part of the diff shown here");
  });
  it("renders hostile comment text and hostile file content inert", () => {
    const html = render([file("<img src=x onerror=alert(1)>.ts", "@@ -1 +1 @@\n+<script>alert(1)</script>")], [thread({ path: "<img src=x onerror=alert(1)>.ts", line: 1 }, "<script>alert(2)</script> [x](javascript:alert(3))")]);
    const bare = html.replace(/="[^"]*"/g, '=""'); // quoted attribute values (escaped text) cannot start a tag or an attribute
    expect(bare).not.toMatch(/<script|<img|<[a-z][^>]*\son[a-z]+\s*=|href="javascript:/i);
    expect(html).not.toContain('href="javascript:');
    expect(html.replace(/<[^>]+>/g, "")).toContain("&lt;script&gt;alert(1)&lt;/script&gt;"); // the highlighter splits it into spans; the text is still escaped
  });
  it("has no control that writes anything: no comment box, reply, resolve, review or 'viewed' checkbox (only the filter form)", () => {
    const html = render([file("src/a.ts", P)], [thread()]);
    expect(html).not.toMatch(/<textarea/i);
    expect(html).not.toMatch(/type="checkbox"/i);
    expect(html).not.toMatch(/\b(Reply|Resolve conversation|Start a review|Add a comment|Submit review|Mark as viewed|Viewed)\b/);
    expect(html.match(/<form\b[^>]*>/g)).toHaveLength(1);
    expect(html).toContain('method="get"');
  });
});

describe("FilesView: file kinds and cut diffs keep their comments", () => {
  const T = (over: Partial<Thread["location"]>, body: string, id: string): Thread => {
    const t = thread(over, body);
    t.rootId = id;
    t.comments[0].githubId = id;
    return t;
  };
  it("a comment on a deleted file (removed line, left side) and one on a renamed file (new path) sit on their lines", () => {
    const del = file("gone.ts", "@@ -1,2 +0,0 @@\n-first\n-second", { status: "removed", additions: 0, deletions: 2 });
    const ren = file("new/name.ts", "@@ -1,2 +1,2 @@\n same\n-before\n+after", { status: "renamed", previousPath: "old/name.ts" });
    const html = render([del, ren], [T({ path: "gone.ts", line: 2, side: "LEFT" }, "on the deleted file", "D"), T({ path: "new/name.ts", line: 2, side: "RIGHT" }, "on the renamed file", "N")]);
    for (const text of ["on the deleted file", "on the renamed file"]) expect(html).toContain(text);
    expect(html).not.toContain("Comments not shown on a line");
    expect(html.indexOf("second")).toBeLessThan(html.indexOf("on the deleted file"));
    expect(html.indexOf("after")).toBeLessThan(html.indexOf("on the renamed file"));
  });
  it("a comment beyond a diff that was cut, or on a file without a text diff, is listed with a reason, not dropped", () => {
    const cut = file("big.ts", "@@ -1,6000 +1,6000 @@\n" + Array.from({ length: 6000 }, (_, i) => ` l${i}`).join("\n"));
    const bin = file("pic.png", null, { status: "added" });
    const html = render([cut, bin], [T({ path: "big.ts", line: 5900 }, "past the cut", "C"), T({ path: "pic.png", line: 1 }, "on a binary file", "B")], "show=" + cut.anchor);
    expect(html).toContain("past the cut");
    expect(html).toContain("on a binary file");
    expect(html).toContain("This line is not part of the diff shown here");
    expect(html).toContain("This file has no text diff to attach the comment to");
  });
});

describe("planRender: large diffs are withheld until asked for", () => {
  const many = (n: number) => `@@ -1,${n} +1,${n} @@\n` + Array.from({ length: n }, (_, i) => ` l${i}`).join("\n");
  it("withholds a file over the large-file limit, and shows it when `show` names its anchor", () => {
    const f = file("big.ts", many(LARGE_FILE_LINES + 10));
    expect(planRender([f], []).get(f.anchor)!.withheld).toBe(true);
    expect(planRender([f], [f.anchor]).get(f.anchor)!.withheld).toBe(false);
    expect(render([f])).toContain("Show this diff");
    expect(render([f])).not.toContain(">l5<");
  });
  it("withholds the files that would push the page past its total budget, in order", () => {
    const n = LARGE_FILE_LINES - 100; // each file is small enough on its own
    const fs = ["a", "b", "c", "d", "e", "f"].map((x) => file(`${x}.ts`, many(n)));
    const plan = planRender(fs, []);
    expect(RENDER_BUDGET_LINES / (n + 1)).toBeLessThan(5); // four fit, the fifth would not
    expect(fs.map((f) => plan.get(f.anchor)!.withheld)).toEqual([false, false, false, false, true, true]);
  });
  it("never withholds a small file, nor a file without a diff", () => {
    const a = file("a.ts", P);
    const b = file("b.png", null);
    const plan = planRender([a, b], []);
    expect(plan.get(a.anchor)!.withheld).toBe(false);
    expect(plan.get(b.anchor)).toMatchObject({ parsed: null, withheld: false });
  });
});

describe("FilesView: every line a comment can link to has its anchor", () => {
  it("has the old and the new number of unchanged lines, and both sides of a changed pair, in both layouts, each once", () => {
    const a = fileAnchor("src/a.ts");
    for (const qs of ["", "view=split"]) {
      const html = render([file("src/a.ts", P)], [], qs);
      for (const id of ["L1", "R1", "L2", "R2", "L3", "R3"]) expect(html.split(`id="${a}${id}"`).length - 1, `${qs || "unified"} ${id}`).toBe(1);
    }
  });
});

describe("FilesView: Open in GitHub Docs", () => {
  const links = (docsRepo: string | null) => {
    const files = [file("docs/a b.md", P), file("gone.md", P, { status: "removed" }), file("src/a.ts", P)];
    return renderToStaticMarkup(<FilesView id={5} data={{ list: { files, complete: true }, threads: [], headSha: "abc", cached: false }} params={parseFilesParams(new URLSearchParams())} from="list" now={NOW} docsRepo={docsRepo} />).match(/href="\/prism\/docs[^"]*"/g) ?? [];
  };
  it("links Markdown files at the commit shown, but not deleted ones or code", () => expect(links("77")).toEqual(['href="/prism/docs/77/docs/a%20b.md?ref=abc"']));
  it("has no link when there is no repository to open them in (a fork)", () => expect(links(null)).toEqual([]));
});
