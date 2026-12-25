import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { NotesView } from "@/lib/prism/pulls/notes";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const { default: DashboardNotes } = await import("./DashboardNotes");

const NOW = Date.parse("2026-11-08T12:00:00Z");
const note = (id: number, over: Partial<NotesView["threads"][number]> = {}) => ({ id, parentId: null, mentions: [], location: null, author: { id: 1, name: "Rina" }, body: `note ${id}`, createdAt: "2026-11-08T10:00:00Z", editedAt: null, deleted: false, mine: false, resolved: null, replies: [], ...over });
const view = (over: Partial<NotesView> = {}): NotesView => ({ canComment: true, threads: [], total: 0, headSha: "abc1234567", people: [], ...over });
const html = (v: NotesView) => renderToStaticMarkup(<DashboardNotes pullRequestId={133} notes={v} now={NOW} />);

describe("DashboardNotes", () => {
  it("says the comments are dashboard-only and shows the composer for someone who may comment", () => {
    const h = html(view());
    expect(h).toContain("Nothing here is sent to GitHub");
    expect(h).toContain("No comments yet");
    expect(h).toContain("<textarea");
    expect(h).toContain(">Comment<");
  });
  it("a reader without the right sees the comments and no box, with the reason", () => {
    const h = html(view({ canComment: false, threads: [note(1)], total: 1 }));
    expect(h).toContain("note 1");
    expect(h).not.toContain("<textarea");
    expect(h).toContain("commenter access");
    expect(h).not.toContain(">Reply<");
  });
  it("Reply appears on a comment but not on a reply; Edit and Delete only on your own", () => {
    const h = html(view({ total: 3, threads: [note(1, { replies: [note(2, { parentId: 1, mine: true }), note(3, { parentId: 1 })] })] }));
    expect((h.match(/>Reply</g) ?? []).length).toBe(1);
    expect((h.match(/>Edit</g) ?? []).length).toBe(1);
    expect((h.match(/>Delete</g) ?? []).length).toBe(1);
  });
  it("a deleted comment with replies shows a tombstone, no text and no actions of its own", () => {
    const h = html(view({ total: 1, threads: [note(1, { deleted: true, body: null, mine: true, replies: [note(2, { parentId: 1 })] })] }));
    expect(h).toContain("This comment was deleted");
    expect(h).toContain("note 2");
    expect((h.match(/>Edit</g) ?? []).length).toBe(0);
  });
  it("names the file, line and side of a line comment, and warns when it was written on an earlier commit", () => {
    const loc = { path: "src/a.ts", line: 12, side: "R" as const, commitSha: "deadbeef00" };
    const h = html(view({ total: 1, threads: [note(1, { location: loc })] }));
    expect(h).toContain("src/a.ts:12");
    expect(h).toContain("new side");
    expect(h).toContain("written on an earlier commit (deadbee)");
    expect(html(view({ total: 1, threads: [note(1, { location: { ...loc, commitSha: "abc1234567" } })] }))).not.toContain("earlier commit");
  });
  it("bolds the people a comment mentions, and only them, with an anchor to link to", () => {
    const h = html(view({ total: 1, threads: [note(7, { body: "ping @Rina Putri and @someone", mentions: [{ id: 3, name: "Rina Putri" }] })] }));
    expect(h).toContain("<strong>@Rina Putri</strong>");
    expect(h).not.toContain("<strong>@someone");
    expect(h).toContain('id="note-7"');
  });
  it("renders comment text as safe Markdown: no raw HTML, no script", () => {
    const h = html(view({ total: 1, threads: [note(1, { body: "**bold**\n\n<script>alert(1)</script>" })] }));
    expect(h).not.toContain("<script>alert");
    expect(h).toContain("<strong>bold</strong>");
  });
});

describe("resolved threads", () => {
  const done = { at: "2026-11-08T11:00:00Z", by: "Oki" };
  it("are folded with who resolved them, keep their comments and can be reopened", () => {
    const h = html(view({ total: 2, threads: [note(1, { resolved: done }), note(2)] })).replaceAll("<!-- -->", "");
    expect(h).toMatch(/<details[^>]*><summary[^>]*>.*Resolved<\/span> by Oki/);
    expect(h).toContain("note 1");
    expect(h).toContain("1 unresolved");
    expect(h.match(/>Reopen thread</g)).toHaveLength(1);
    expect(h.match(/>Resolve thread</g)).toHaveLength(1);
  });
  it("a reader without the right gets no button", () => expect(html(view({ canComment: false, total: 1, threads: [note(1, { resolved: done })] }))).not.toContain("Reopen thread"));
});
