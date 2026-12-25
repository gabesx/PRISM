import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Facets, ListResult, PrListItem } from "@/lib/prism/pulls/list";
import { parseQuery } from "@/lib/prism/pulls/search";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/prism", useSearchParams: () => new URLSearchParams() }));
const { default: PrList } = await import("./PrList");

const NOW = Date.parse("2026-11-08T12:00:00Z");
const item = (n: number, over: Partial<PrListItem> = {}): PrListItem => ({
  id: n, repositoryId: 1, repository: "allofresh/alpha", number: n, title: `Title ${n}`, state: "open", isDraft: false, authorLogin: "alice", authorType: "User", reviewState: "none", reviewDecision: null,
  checkState: "success", checkTotal: 2, checkPartial: false, commentCount: 3, labels: [], assignees: [], executorName: null, requestedReviewers: [], requestedTeams: [], createdAt: "2026-11-07T12:00:00Z", updatedAt: "2026-11-08T11:00:00Z",
  closedAt: null, mergedAt: null, headRef: "f", baseRef: "main", unseen: false, ...over,
});
const FACETS: Facets = { repositories: [{ id: 1, fullName: "allofresh/alpha" }, { id: 2, fullName: "allofresh/charlie" }], authors: [{ login: "alice", count: 2 }], labels: [{ name: "bug", color: null, count: 1 }], assignees: [], executors: [{ name: "Qyaqya", count: 1 }] };
const result = (over: Partial<ListResult> = {}): ListResult => ({
  view: "all", hasAccess: true, tab: "open", counts: { open: 2, closed: 5 }, total: 2, page: 1, perPage: 25, items: [item(1), item(2)], teamRequested: [], teamRequestedMore: false, identity: null, query: parseQuery(""), queryText: "",
  freshness: { state: "fresh", oldestSuccessAt: "2026-11-08T11:50:00Z", repositories: [] }, ...over,
});
const render = (r: ListResult) => renderToStaticMarkup(<PrList result={r} facets={FACETS} now={NOW} />);

describe("PrList", () => {
  it("shows the title, the search, the two tabs with real counts, and one row per pull request linking to its detail page with the view it came from", () => {
    const html = render(result());
    expect(html).toContain("Pull Request List");
    expect(html).toContain('role="search"');
    expect(html).toMatch(/Open\s*<span[^>]*>2<\/span>/);
    expect(html).toMatch(/Closed\s*<span[^>]*>5<\/span>/);
    expect(html).toContain('href="/prism/pull-requests/1?from=list"');
    expect(html).toContain("Title 2");
    expect(html).toContain("#1 · allofresh/alpha");
  });
  it("has no New pull request button (creating pull requests is outside this phase)", () => {
    expect(render(result()).toLowerCase()).not.toMatch(/new pull request|create pull request|new pr\b/);
  });
  it("each personal view has its own title and its rows return to that view", () => {
    const authored = render(result({ view: "authored" }));
    expect(authored).toContain("Authored by me");
    expect(authored).toContain("from=authored");
    expect(render(result({ view: "assigned" }))).toContain("from=assigned");
    expect(render(result({ view: "review-requests" }))).toContain("from=review");
  });
  it("shows the state, review and check of a row in words, and never a tick for pending, failing or missing checks", () => {
    const html = render(result({ items: [
      item(1, { state: "merged", mergedAt: "2026-11-08T10:00:00Z", reviewState: "approved" }),
      item(2, { isDraft: true, checkState: "pending", checkTotal: 4, reviewState: "changes_requested" }),
      item(3, { checkState: "failure", checkTotal: 1 }),
      item(4, { checkState: "none", checkTotal: null }),
    ] }));
    expect(html).toContain("Merged");
    expect(html).toContain("Approved");
    expect(html).toContain("Draft");
    expect(html).toContain("Changes requested");
    expect(html).toContain("Checks running (4)");
    expect(html).toContain("Checks failed (1)");
    expect(html).toContain("No checks reported");
    expect(html).toContain("merged 2 hours ago");
    expect(html.match(/Checks passed/g)?.length).toBe(1); // only the merged one, whose fixture is "success"
  });
  it("says so when there is no access, instead of an empty list", () => {
    const html = render(result({ hasAccess: false, items: [], counts: { open: 0, closed: 0 } }));
    expect(html).toContain("No repositories to show yet");
    expect(html).not.toContain('role="search"');
  });
  it("says why a personal view is empty when the GitHub account is not linked (and shows no list)", () => {
    const html = render(result({ view: "authored", items: [], identity: { status: "unlinked", reason: "not_linked" } }));
    expect(html).toContain("Your GitHub account is not linked.");
    expect(html).toContain("Click your name at the bottom of the sidebar");
    expect(html).not.toContain('aria-label="Pull requests"');
  });
  it("the Assigned view keeps its list when the GitHub account is not linked (explicit executor assignments need none) and explains what is left out", () => {
    const html = render(result({ view: "assigned", items: [item(7)], total: 1, counts: { open: 1, closed: 0 }, identity: { status: "unlinked", reason: "not_linked" } }));
    expect(html).toContain("Title 7");
    expect(html).toContain('aria-label="Pull requests"');
    expect(html).toContain("not included while nobody is set as the executor");
    expect(html).toContain("where you are the executor");
  });
  it("shows each freshness state: never synchronised, first sync running, stale, rate-limit paused; nothing when fresh", () => {
    expect(render(result({ freshness: { state: "never", oldestSuccessAt: null, repositories: [] } }))).toContain("have not been synchronised yet");
    expect(render(result({ freshness: { state: "partial", oldestSuccessAt: null, repositories: [] } }))).toContain("first synchronisation is still running");
    const stale = render(result({ freshness: { state: "stale", oldestSuccessAt: "2026-11-08T05:00:00Z", repositories: [] } }));
    expect(stale).toContain("Data may be out of date");
    expect(stale).toContain("7 hours ago");
    expect(render(result({ freshness: { state: "stale", oldestSuccessAt: null, repositories: [{ repositoryId: 1, fullName: "x/y", lastSuccessAt: null, backfillComplete: true, status: "paused", pausedUntil: "2026-11-08T13:00:00Z", lastErrorCode: "rate_limited" }] } }))).toContain("rate limit");
    const fresh = render(result());
    expect(fresh).not.toContain("out of date");
    expect(fresh).not.toContain("not been synchronised");
  });
  it("tells the person which parts of the search were ignored", () => {
    const html = render(result({ query: parseQuery("frobnicate:yes author:alice"), queryText: "frobnicate:yes author:alice" }));
    expect(html).toContain("Part of the search was not understood and was ignored.");
    expect(html).toContain("frobnicate:yes");
  });
  it("distinguishes 'nothing matches this search' from 'no pull requests yet'", () => {
    expect(render(result({ items: [], total: 0, queryText: "label:x" }))).toContain("No pull requests match this search.");
    expect(render(result({ items: [], total: 0, counts: { open: 0, closed: 0 } }))).toContain("There are no pull requests in your repositories yet.");
  });
  it("keeps the search and the tab in the links, and paginates", () => {
    const html = render(result({ queryText: "label:bug", total: 60, page: 2, perPage: 25, tab: "closed" }));
    expect(html).toContain("Page 2 of 3");
    expect(html).toContain("q=label%3Abug");
    expect(html).toContain("tab=closed");
    expect(html).toContain("page=3");
    expect(html).toContain('rel="prev"');
  });
  it("lists team review requests apart, only in the Review Request view, with the reason", () => {
    const team = [item(9, { requestedTeams: ["qa"], title: "Needs QA" })];
    const html = render(result({ view: "review-requests", teamRequested: team, identity: { status: "linked", login: "alice", loginKey: "alice", githubUserId: null } }));
    expect(html).toContain("Requested from a team");
    expect(html).toContain("Needs QA");
    expect(html).toContain("cannot tell which teams you belong to");
    expect(render(result({ view: "all", teamRequested: team }))).not.toContain("Requested from a team");
  });
  it("offers the filters with text labels: repository (only when more than one), author, labels, reviews, assignee, sort", () => {
    const html = render(result());
    for (const label of ["Repository", "Author", "Labels", "Reviews", "Assignee", "Done by", "Sort"]) expect(html).toContain(`<span>${label}</span>`);
    const single = renderToStaticMarkup(<PrList result={result()} facets={{ ...FACETS, repositories: [FACETS.repositories[0]] }} now={NOW} />);
    expect(single).not.toContain("<span>Repository</span>");
  });
  it("never renders a title as markup (a hostile title stays text)", () => {
    const html = render(result({ items: [item(1, { title: '<img src=x onerror=alert(1)>' })] }));
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
  it("the other tab's link leaves out a state in the search (it would win over the tab, so the click would do nothing); the current tab keeps it", () => {
    const html = render(result({ queryText: "state:closed label:bug", query: parseQuery("state:closed label:bug"), tab: "closed" }));
    expect(html).toMatch(/href="\/prism\?q=label%3Abug"[^>]*>\s*Open/);
    expect(html).toMatch(/href="\/prism\?q=state%3Aclosed\+label%3Abug&amp;tab=closed"[^>]*>\s*Closed/);
  });
  it("says a page past the end does not exist, instead of claiming nothing matches", () => {
    const html = render(result({ items: [], total: 60, page: 99, queryText: "fix" }));
    expect(html.replace(/<!-- -->/g, "")).toContain("There is no page 99.");
    expect(html).toContain('href="/prism?q=fix"');
    expect(html).not.toContain("No pull requests match");
    expect(html).not.toContain("of 3");
  });
  it("says when more team requests exist than are shown", () => {
    const over = { view: "review-requests" as const, teamRequested: [item(9)], identity: { status: "linked" as const, login: "a", loginKey: "a", githubUserId: null } };
    expect(render(result({ ...over, teamRequestedMore: true }))).toContain("are shown. Narrow the search");
    expect(render(result(over))).not.toContain("Narrow the search");
  });
});

describe("what is the person's own, and what leaves the page", () => {
  it("marks only pull requests changed since they were opened, in words", () => {
    expect(render(result())).not.toContain("Updated since you opened it");
    expect(render(result({ items: [item(1, { unseen: true }), item(2)] })).match(/Updated since you opened it/g)).toHaveLength(1);
  });
  it("exports exactly the list shown, and says beforehand when it will be cut off", () => {
    const html = render(result({ view: "assigned", tab: "closed", queryText: "label:bug" })).replaceAll("&amp;", "&");
    expect(html).toContain('href="/api/prism/pull-requests/export?view=assigned&tab=closed&q=label%3Abug"');
    expect(html).toContain("Export CSV</a>");
    expect(render(result({ total: 9000 })).replaceAll("<!-- -->", "")).toContain("Export CSV (first 5,000)</a>");
    expect(render(result({ total: 0, items: [] }))).not.toContain("Export CSV");
  });
  it("lists saved views with a named button for each action, and the search help", () => {
    const saved = [{ id: 1, name: "My bugs", view: "all" as const, tab: "open" as const, query: "label:bug", pinned: true, href: "/prism?q=label%3Abug" }];
    const html = renderToStaticMarkup(<PrList result={result()} facets={FACETS} saved={saved} now={NOW} />);
    expect(html).toContain('href="/prism?q=label%3Abug"');
    expect(html).toContain('aria-label="Unpin My bugs from the sidebar"');
    expect(html).toContain('aria-label="Delete My bugs"');
    expect(html).toContain("has:unresolved-comments");
  });
});
