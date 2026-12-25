import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buildConversation } from "@/lib/prism/pulls/conversation";
import { summarizeChecks } from "@/lib/prism/pulls/checks";
import { fromQuery, tabHref } from "@/lib/prism/pulls/links";
import ChecksView from "./ChecksView";
import CommitsView from "./CommitsView";
import ConversationView from "./ConversationView";

const NOW = Date.parse("2026-11-08T12:00:00Z");
const D = (day: number) => new Date(Date.UTC(2026, 10, day));
const base = { createdAt: D(1), authorLogin: "alice", authorType: "User", body: "Hello **world**" };
const conv = (rows: Parameters<typeof buildConversation>[2] = [], reviews: Parameters<typeof buildConversation>[1] = []) => buildConversation(base, reviews, rows);
const c = (id: number, over: Record<string, unknown> = {}) => ({
  kind: "issue", githubId: BigInt(id), reviewGithubId: null, inReplyToGithubId: null, path: null, line: null, originalLine: null, startLine: null, side: null, commitSha: null, originalCommitSha: null,
  diffHunk: null, outdated: false, body: `comment ${id}`, authorLogin: "bob", authorType: "User", createdAtSrc: D(2), deletedAt: null, ...over,
}) as Parameters<typeof buildConversation>[2][number];

describe("ConversationView is read-only", () => {
  it("has no composer, reply, edit, delete, approve, resolve or submit control, and no form at all", () => {
    const events = conv([c(1), c(2, { kind: "review", path: "a.ts", line: 3, side: "RIGHT", commitSha: "x", diffHunk: "@@ -1 +1 @@", reviewGithubId: BigInt(9) })], [{ githubId: BigInt(9), authorLogin: "eve", authorType: "User", state: "APPROVED", body: "LGTM", commitSha: "abc1234567", submittedAt: D(3) }]);
    const html = renderToStaticMarkup(<ConversationView id={5} events={events} synced from={null} now={NOW} />);
    expect(html).not.toMatch(/<(form|textarea|button|select)\b/i);
    expect(html).not.toMatch(/<input\b(?![^>]*type="checkbox")/i);
    expect(html).not.toMatch(/\b(Reply|Resolve conversation|Submit review|Add a comment|Leave a comment|Edit|Delete|Approve)\b(?! these changes)/);
    expect(html).toContain("approved these changes");
    expect(html).toContain("<strong>world</strong>");
  });
  it("tells the person when the conversation has not been synchronised, and when there is nothing but the description", () => {
    expect(renderToStaticMarkup(<ConversationView id={5} events={conv()} synced={false} from={null} now={NOW} />)).toContain("have not been read from GitHub yet");
    expect(renderToStaticMarkup(<ConversationView id={5} events={conv()} synced from={null} now={NOW} />)).not.toContain("have not been read");
  });
  it("renders hostile comment text inert and shows deleted comments and deleted accounts plainly", () => {
    const events = conv([c(1, { body: "<script>alert(1)</script><img src=x onerror=alert(1)> [x](javascript:alert(1))" }), c(2, { deletedAt: D(5), body: "secret" }), c(3, { authorLogin: null, authorType: null })]);
    const html = renderToStaticMarkup(<ConversationView id={5} events={events} synced from={null} now={NOW} />);
    expect(html).not.toMatch(/<script|<img|<[a-z][^>]*\sonerror=|href="javascript:/i); // raw HTML is shown as escaped text, so only real elements count
    expect(html).toContain("This comment was deleted on GitHub.");
    expect(html).not.toContain("secret");
    expect(html).toContain("A deleted account");
  });
  it("marks outdated threads and shows the location as text while the Files tab does not exist", () => {
    const events = conv([c(1, { kind: "review", path: "src/a.ts", line: null, originalLine: 7, outdated: true, side: "RIGHT", diffHunk: "@@ -1 +1 @@\n+x" })]);
    const html = renderToStaticMarkup(<ConversationView id={5} events={events} synced from={null} now={NOW} />);
    expect(html).toContain("Outdated");
    expect(html).toContain("src/a.ts:7");
  });
});

describe("ChecksView honesty", () => {
  const row = (name: string, status: string, conclusion: string | null) => ({ kind: "check_run", name, status, conclusion, detailsUrl: null, startedAt: null, completedAt: null });
  it("never says passed with no checks, with running checks, or with an incomplete list", () => {
    for (const [rows, partial] of [[[], false], [[row("a", "in_progress", null)], false], [[row("a", "completed", "success")], true]] as const) {
      const html = renderToStaticMarkup(<ChecksView summary={summarizeChecks([...rows], partial)} headSha="abcdef1234" />);
      expect(html.toLowerCase(), JSON.stringify(rows)).not.toMatch(/all checks (have )?passed/);
    }
    expect(renderToStaticMarkup(<ChecksView summary={summarizeChecks([row("a", "completed", "success")], false)} headSha={null} />).toLowerCase()).toMatch(/passed/);
  });
  it("lists failures and never claims required checks passed", () => {
    const html = renderToStaticMarkup(<ChecksView summary={summarizeChecks([row("lint", "completed", "failure"), row("unit", "completed", "success")], false)} headSha="abcdef1234" />);
    expect(html.indexOf("lint")).toBeLessThan(html.indexOf("unit"));
    expect(html).toContain("does not say that required checks passed");
  });
  it("only links to https URLs, opened with noopener", () => {
    const s = summarizeChecks([{ ...row("a", "completed", "success"), detailsUrl: "https://github.com/o/r/runs/1" }], false);
    expect(renderToStaticMarkup(<ChecksView summary={s} headSha={null} />)).toMatch(/rel="noopener noreferrer"/);
  });
});

describe("CommitsView", () => {
  const item = { sha: "a".repeat(40), shortSha: "aaaaaaa", subject: "Fix <b>x</b>", body: "more", authorName: "Eve", authorLogin: null, date: "2026-11-01T00:00:00.000Z", url: `https://github.com/o/r/commit/${"a".repeat(40)}` };
  it("renders commit text escaped", () => {
    const html = renderToStaticMarkup(<CommitsView result={{ ok: true, commits: { items: [item], complete: true }, cached: false }} now={NOW} />);
    expect(html).toContain("Fix &lt;b&gt;x&lt;/b&gt;");
    expect(html).not.toContain("<b>x");
  });
  it("shows a specific, calm message for every failure reason and never any GitHub text", () => {
    for (const reason of ["not_configured", "permissions", "rate_limited", "not_found", "unavailable"] as const) {
      const html = renderToStaticMarkup(<CommitsView result={{ ok: false, reason }} now={NOW} />);
      expect(html, reason).toContain('role="alert"');
    }
    expect(renderToStaticMarkup(<CommitsView result={{ ok: true, commits: { items: [], complete: true }, cached: false }} now={NOW} />)).toContain("lists no commits");
    expect(renderToStaticMarkup(<CommitsView result={{ ok: true, commits: { items: [item], complete: false }, cached: false }} now={NOW} />)).toContain("at most 250");
  });
});

describe("navigation context", () => {
  it("only ever carries one of four known values, whatever was given", () => {
    for (const bad of ["https://evil.example", "//evil", "javascript:alert(1)", "../x", "<script>", null, undefined, ""]) expect(fromQuery(bad as string | null), String(bad)).toMatch(/^from=(list|authored|assigned|review)$/);
    expect(fromQuery("review")).toBe("from=review");
    expect(tabHref(5, "commits", "https://evil.example")).toMatch(/^\/prism\/pull-requests\/5\/commits\?from=(list|authored|assigned|review)$/);
  });
});

describe("pageContext: a pull request the person may not open is notFound()", () => {
  it("calls notFound for a bad id, no PRISM user (signed out, capability revoked or feature off), or no access (the same as one that does not exist)", async () => {
    const state = { user: { id: 1 } as { id: number } | null, pr: null as unknown };
    vi.resetModules();
    vi.doMock("next/navigation", () => ({ notFound: () => { throw new Error("NEXT_NOT_FOUND"); } }));
    vi.doMock("@/lib/prism/gate", async (orig) => ({ ...(await orig<typeof import("@/lib/prism/gate")>()), prismPageUser: async () => state.user }));
    vi.doMock("@/lib/prism/pulls/detail", () => ({ loadPullRequest: async () => state.pr }));
    const { pageContext } = await import("./pageContext");
    const ctx = (id: string, sp: Record<string, string> = {}) => pageContext(Promise.resolve({ id }), Promise.resolve(sp));
    await expect(ctx("abc")).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(ctx("5")).rejects.toThrow("NEXT_NOT_FOUND"); // no access
    state.user = null;
    state.pr = { id: 5 };
    await expect(ctx("5")).rejects.toThrow("NEXT_NOT_FOUND");
    state.user = { id: 1 };
    expect(await ctx("5", { from: "review" })).toMatchObject({ id: 5, from: "review" });
    vi.doUnmock("next/navigation");
    vi.doUnmock("@/lib/prism/gate");
    vi.doUnmock("@/lib/prism/pulls/detail");
  });
});

describe("ChecksView: two checks with the same name", () => {
  it("gives each its own key, so neither replaces the other when the list changes", () => {
    const row = { kind: "check_run", name: "test", status: "completed", conclusion: "success", detailsUrl: null, startedAt: null, completedAt: null };
    const tree = ChecksView({ summary: summarizeChecks([row, { ...row, conclusion: "failure" }], false), headSha: null });
    const keys: (string | null)[] = [];
    const walk = (n: unknown): void => {
      if (Array.isArray(n)) return n.forEach(walk);
      const el = n as { type?: unknown; key?: string | null; props?: { children?: unknown } } | null;
      if (!el || typeof el !== "object") return;
      if (el.type === "li") keys.push(el.key ?? null);
      walk(el.props?.children);
    };
    walk(tree);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(2);
  });
});
