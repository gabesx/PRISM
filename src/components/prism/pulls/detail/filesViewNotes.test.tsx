import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ChangedFile, FilesData } from "@/lib/prism/pulls/detail";
import { fileAnchor } from "@/lib/prism/pulls/diff";
import { parseFilesParams } from "@/lib/prism/pulls/filesParams";
import type { NoteThread, NotesView } from "@/lib/prism/pulls/notes";

vi.mock("next/link", () => ({ default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const { default: FilesView } = await import("./FilesView");

const NOW = Date.parse("2026-11-08T12:00:00Z");
const P = "@@ -1,3 +1,3 @@\n keep\n-old\n+new\n tail";
const file = (path: string, patch: string | null): ChangedFile => ({ path, anchor: fileAnchor(path), previousPath: null, status: "modified", additions: 1, deletions: 1, patch, patchDropped: false });
const note = (id: number, path: string, line: number, side: "L" | "R", body = `note ${id}`): NoteThread => ({ id, parentId: null, mentions: [], location: { path, line, side, commitSha: "abc" }, author: { id: 1, name: "Rina" }, body, createdAt: "2026-11-08T10:00:00Z", editedAt: null, deleted: false, mine: false, resolved: null, replies: [] });
const view = (threads: NoteThread[], canComment = true): NotesView => ({ canComment, threads, total: threads.length, headSha: "abc", people: [] });
const render = (files: ChangedFile[], notes: NotesView | null | undefined, qs = "") => {
  const data: FilesData = { list: { files, complete: true }, threads: [], headSha: "abc", cached: false };
  return renderToStaticMarkup(<FilesView id={5} data={data} params={parseFilesParams(new URLSearchParams(qs))} from="list" now={NOW} notes={notes} />);
};
const buttons = (h: string) => [...h.matchAll(/data-add-comment="" data-line="(\d+)" data-side="([LR])"/g)].map((m) => `${m[2]}${m[1]}`);

describe("Files changed: dashboard comments on a line", () => {
  it("gives someone who may comment a '+' on removed (old side) and added or unchanged (new side) lines, and none on headers", () => {
    expect(buttons(render([file("a.ts", P)], view([])))).toEqual(["R1", "L2", "R2", "R3"]);
  });
  it("side by side: one '+' per line, the old side for removed lines and the new side for the rest (an unchanged line is not offered twice)", () => {
    expect(buttons(render([file("a.ts", P)], view([]), "view=split")).sort()).toEqual(["L2", "R1", "R2", "R3"]);
  });
  it("shows no '+' and no box to a reader, to someone with no notes data, or on a file without a diff, but still shows the comments", () => {
    for (const n of [view([note(1, "a.ts", 2, "R")], false), null, undefined]) expect(buttons(render([file("a.ts", P)], n))).toEqual([]);
    expect(buttons(render([file("bin.png", null)], view([])))).toEqual([]);
    const h = render([file("a.ts", P)], view([note(1, "a.ts", 2, "R")], false));
    expect(h).toContain("note 1");
    expect(h).not.toContain("<textarea");
  });
  it("puts a comment under exactly the line and side it names, labelled as dashboard-only", () => {
    const h = render([file("a.ts", P)], view([note(1, "a.ts", 2, "L", "on the removed line")]));
    const at = h.indexOf("on the removed line");
    expect(at).toBeGreaterThan(h.indexOf(">old<"));
    expect(at).toBeLessThan(h.indexOf(">new<"));
    expect(h).toContain("only visible here, not on GitHub");
  });
  it("marks the comment rows so the comment box is inserted after them", () => {
    expect(render([file("a.ts", P)], view([note(1, "a.ts", 2, "R")]))).toContain('data-line-comments=""');
  });
  it("lists a comment whose line is no longer in the diff under its file, with its location, never on a guessed line", () => {
    const h = render([file("a.ts", P)], view([note(1, "a.ts", 99, "R", "stale one")]));
    expect(h).toContain("Dashboard comments not shown on a line");
    expect(h).toContain("a.ts:99");
    expect(h).toContain("stale one");
  });
  it("lists a comment on a file that is not in the diff at the bottom, and keeps other files' comments separate", () => {
    const h = render([file("a.ts", P)], view([note(1, "gone.ts", 3, "R", "orphan"), note(2, "a.ts", 2, "R", "mine here")]));
    expect(h).toContain("Dashboard comments on files that are not in this diff");
    expect(h).toContain("gone.ts:3");
    expect(h.indexOf("mine here")).toBeLessThan(h.indexOf("Dashboard comments on files that are not in this diff"));
  });
  it("escapes comment text: no raw HTML from a comment reaches the page", () => {
    const h = render([file("a.ts", P)], view([note(1, "a.ts", 2, "R", "<img src=x onerror=alert(1)>")]));
    expect(h.replace(/="[^"]*"/g, '=""')).not.toMatch(/<img/i);
  });
  it("lists a comment written on an earlier commit under its file with the warning, not on the line that has its number now", () => {
    const old = note(1, "a.ts", 2, "R", "about the old code");
    const h = render([file("a.ts", P)], view([{ ...old, location: { ...old.location!, commitSha: "0123456789" } }]));
    expect(h).not.toContain("data-line-comments");
    expect(h.replace(/<!-- -->/g, "")).toContain("written on an earlier commit (0123456)");
    expect(h).toContain("about the old code");
  });
});
