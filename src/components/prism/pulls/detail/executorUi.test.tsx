import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PrDetail } from "@/lib/prism/pulls/detail";
import type { PrListItem } from "@/lib/prism/pulls/list";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/prism", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }));
const { default: ExecutorPicker } = await import("./ExecutorPicker");
const { default: PrSidebar } = await import("./PrSidebar");
const { default: PrRow } = await import("../PrRow");
const { default: PrDetailFrame } = await import("./PrDetailFrame");

const NOW = Date.parse("2026-11-08T12:00:00Z");
const pr = (over: Partial<PrDetail> = {}): PrDetail => ({
  id: 5, repositoryId: 1, repository: "allofresh/alpha", number: 5, title: "T", state: "open", isDraft: false, url: null, body: null, authorLogin: "fjrkurrniawan", authorIsBot: false, baseRef: "main", headRef: "f", headSha: null, headRepoFullName: null, isFork: false,
  additions: 1, deletions: 1, changedFiles: 1, commitCount: 1, commentCount: 0, reviewState: "none", reviewDecision: null, milestone: null, mergedBy: null, createdAt: "2026-11-07T12:00:00Z", updatedAt: "2026-11-08T11:00:00Z", closedAt: null, mergedAt: null,
  syncedAt: "2026-11-08T11:00:00Z", conversationSyncedAt: null, labels: [], assignees: [], executor: null, requestedReviewers: [], requestedTeams: [], reviewers: [],
  checks: { overall: "none", total: 0, partial: false, counts: { failed: 0, running: 0, attention: 0, passed: 0, skipped: 0 }, items: [] }, ...over,
}) as PrDetail;
const item = (over: Partial<PrListItem> = {}): PrListItem => ({
  id: 5, repositoryId: 1, repository: "allofresh/alpha", number: 5, title: "T", state: "open", isDraft: false, authorLogin: "fjrkurrniawan", authorType: "User", reviewState: "none", reviewDecision: null, checkState: null, checkTotal: null, checkPartial: false, commentCount: 0,
  labels: [], assignees: [], executorName: null, requestedReviewers: [], requestedTeams: [], createdAt: "2026-11-07T12:00:00Z", updatedAt: "2026-11-08T11:00:00Z", closedAt: null, mergedAt: null, headRef: "f", baseRef: "main", ...over,
}) as PrListItem;

describe("by author / executor", () => {
  it("the list row shows 'by author / author' when nobody is set, and 'by author / executor' when someone is", () => {
    const html = (i: PrListItem) => renderToStaticMarkup(<ul><PrRow item={i} view="all" now={NOW} /></ul>).replace(/<!-- -->/g, "");
    expect(html(item())).toContain("by fjrkurrniawan / fjrkurrniawan");
    expect(html(item({ executorName: "Qyaqya" }))).toContain("by fjrkurrniawan / Qyaqya");
  });
  it("the pull request header shows the same", () => {
    const html = (p: PrDetail) => renderToStaticMarkup(<PrDetailFrame pr={p} active="conversation" from="list" now={NOW}>x</PrDetailFrame>).replace(/<!-- -->/g, "");
    expect(html(pr())).toContain("by fjrkurrniawan / <span");
    expect(html(pr())).toMatch(/by fjrkurrniawan \/ <span[^>]*>fjrkurrniawan<\/span>/);
    expect(html(pr({ executor: { id: 2, name: "Qyaqya" } }))).toMatch(/by fjrkurrniawan \/ <span[^>]*>Qyaqya<\/span>/);
  });
});

describe("ExecutorPicker and the sidebar", () => {
  const picker = (current: { id: number; name: string } | null) => renderToStaticMarkup(<ExecutorPicker pullRequestId={5} authorLogin="fjrkurrniawan" current={current} candidates={[{ id: 1, name: "Me" }, { id: 2, name: "Qyaqya" }]} />);
  it("offers the people it is given, 'Not set (the author)' first, preselects the current executor, and says nothing goes to GitHub", () => {
    const html = picker({ id: 2, name: "Qyaqya" });
    expect(html).toContain("Not set (the author)");
    expect(html).toMatch(/<option value="2" selected="">Qyaqya<\/option>/);
    expect(html).toContain("nothing is changed on GitHub");
    expect(html.indexOf("Not set")).toBeLessThan(html.indexOf("Me<"));
  });
  it("shows the author as the executor when nobody is set; the Save button starts disabled (nothing changed)", () => {
    const html = picker(null);
    expect(html).toContain("fjrkurrniawan (the author)");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Save<\/button>/);
  });
  it("the sidebar renders the picker only when it was given choices (an authorised person); otherwise it shows the executor read-only", () => {
    expect(renderToStaticMarkup(<PrSidebar pr={pr()} executorChoices={{ current: null, candidates: [{ id: 1, name: "Me" }] }} />)).toContain("<select");
    const ro = renderToStaticMarkup(<PrSidebar pr={pr({ executor: { id: 2, name: "Qyaqya" } })} />);
    expect(ro).not.toContain("<select");
    expect(ro).toContain("Qyaqya");
  });
  it("renders hostile account names as text", () => {
    const html = renderToStaticMarkup(<ExecutorPicker pullRequestId={5} authorLogin={null} current={{ id: 3, name: "<img src=x onerror=alert(1)>" }} candidates={[{ id: 3, name: "<img src=x onerror=alert(1)>" }]} />);
    expect(html).not.toMatch(/<img/);
    expect(html).toContain("&lt;img");
  });
});

describe("the sidebar's reviewers", () => {
  const html = (over: Partial<PrDetail>) => renderToStaticMarkup(<PrSidebar pr={pr(over)} />).replace(/<!-- -->/g, "");
  it("shows a comment-only review", () => {
    const h = html({ reviewers: [{ login: "eve", state: "commented" }] });
    expect(h).toMatch(/eve <span[^>]*>Commented/);
    expect(h).not.toContain("No reviews yet");
  });
  it("shows a reviewer who was asked again as awaiting review, with the earlier verdict as history", () => {
    const h = html({ reviewers: [{ login: "Eve", state: "approved" }, { login: "bob", state: "approved" }], requestedReviewers: ["eve"] });
    expect(h).toMatch(/Eve <span[^>]*>Awaiting review again \(earlier: approved\)/);
    expect(h).toMatch(/bob <span[^>]*>Approved/);
    expect(h.match(/Awaiting review/g)).toHaveLength(1);
  });
});
