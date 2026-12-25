import { describe, expect, it } from "vitest";
import { MAX_TEXT } from "../constants";
import { deriveReviewState, mapActor, mapCheckContext, mapComment, mapPullRequest, prState } from "./mapper";
import { pr } from "./testGithub";

describe("mapPullRequest", () => {
  it("joins the oldest and the newest reviews, each once", () => {
    const review = (id: number, state: string, days: number) => ({ databaseId: id, state, submittedAt: new Date(Date.UTC(2026, 0, days)).toISOString(), author: { login: `r${id}`, __typename: "User", databaseId: id } });
    const m = mapPullRequest(pr(7, { firstReviews: { nodes: [review(1, "COMMENTED", 1), review(2, "APPROVED", 2)] }, reviews: { totalCount: 150, nodes: [review(2, "APPROVED", 2), review(3, "CHANGES_REQUESTED", 3)] } }))!;
    expect(m.reviews.map((r) => Number(r.githubId))).toEqual([1, 2, 3]);
    expect(deriveReviewState(m.reviews)).toBe("changes_requested");
  });
  it("maps an open pull request completely", () => {
    const m = mapPullRequest(pr(7, { title: "Fix it", labels: { nodes: [{ name: "bug", color: "d73a4a" }, { name: "bug", color: "d73a4a" }, { name: "wip", color: null }] }, assignees: { nodes: [{ login: "Bob", databaseId: 22 }] }, reviewRequests: { nodes: [{ requestedReviewer: { __typename: "User", login: "Carol", databaseId: 33 } }, { requestedReviewer: { __typename: "Team", slug: "qa-team", databaseId: 44 } }, { requestedReviewer: { __typename: "Bot", login: "x" } }] }, milestone: { title: "v2", number: 3 }, comments: { totalCount: 4 }, reviewDecision: "APPROVED" }))!;
    expect(m.pr).toMatchObject({ number: 7, githubId: BigInt(1007), title: "Fix it", state: "open", isDraft: false, authorLogin: "Alice", authorKey: "alice", authorGithubId: BigInt(11), authorType: "User", baseRef: "main", headRef: "feature-7", headRepoFullName: "allofresh/repo", milestoneTitle: "v2", milestoneNumber: 3, commentCount: 4, reviewDecision: "APPROVED", checkState: "success", checkTotal: 1, checkPartial: false });
    expect(m.labels).toEqual([{ name: "bug", color: "d73a4a" }, { name: "wip", color: null }]); // duplicates collapse
    expect(m.people).toEqual([
      { role: "assignee", login: "Bob", loginKey: "bob", githubId: BigInt(22) },
      { role: "requested_reviewer", login: "Carol", loginKey: "carol", githubId: BigInt(33) },
      { role: "requested_team", login: "qa-team", loginKey: "qa-team", githubId: BigInt(44) }, // a bot reviewer is not a person to ask
    ]);
  });
  it("derives merged, closed and draft states from GitHub's fields", () => {
    expect(mapPullRequest(pr(1, { state: "MERGED", mergedAt: "2026-11-01T00:00:00Z", mergedBy: { login: "Dan" } }))!.pr).toMatchObject({ state: "merged", mergedByLogin: "Dan" });
    expect(mapPullRequest(pr(2, { state: "CLOSED" }))!.pr.state).toBe("closed");
    expect(mapPullRequest(pr(3, { state: "CLOSED", mergedAt: "2026-11-01T00:00:00Z" }))!.pr.state).toBe("merged");
    expect(mapPullRequest(pr(4, { isDraft: true }))!.pr.isDraft).toBe(true);
    expect(prState("weird", null)).toBeNull();
  });
  it("copes with a deleted account (no author), a bot, and a fork", () => {
    expect(mapPullRequest(pr(1, { author: null }))!.pr).toMatchObject({ authorLogin: null, authorKey: null, authorGithubId: null });
    expect(mapPullRequest(pr(2, { author: { login: "dependabot", __typename: "Bot", databaseId: 99 } }))!.pr).toMatchObject({ authorType: "Bot", authorKey: "dependabot" });
    expect(mapPullRequest(pr(3, { headRepository: { nameWithOwner: "someone/fork" } }))!.pr.headRepoFullName).toBe("someone/fork");
    expect(mapPullRequest(pr(4, { headRepository: null }))!.pr.headRepoFullName).toBeNull();
  });
  it("keeps only known review states and valid review rows", () => {
    const m = mapPullRequest(pr(1, { reviews: { totalCount: 4, nodes: [
      { databaseId: 1, state: "APPROVED", submittedAt: "2026-11-02T00:00:00Z", body: "ok", commit: { oid: "abc" }, author: { login: "Eve", __typename: "User", databaseId: 5 } },
      { databaseId: 2, state: "changes_requested", submittedAt: null, body: "", author: null },
      { databaseId: 3, state: "SOMETHING_NEW", submittedAt: null },
      { state: "APPROVED" },
    ] } }))!;
    expect(m.reviews.map((r) => [r.githubId, r.state])).toEqual([[BigInt(1), "APPROVED"], [BigInt(2), "CHANGES_REQUESTED"]]);
    expect(m.reviews[1].body).toBeNull();
  });
  it("maps the check rollup of the head commit: success, failure, pending, and none", () => {
    const withRollup = (state: string | null, oid?: string) => pr(1, { headCommit: { nodes: [{ commit: { oid: oid ?? "01".repeat(20), statusCheckRollup: state === null ? null : { state, contexts: { totalCount: 0, nodes: [] } } } }] } });
    expect(mapPullRequest(withRollup("SUCCESS"))!.pr.checkState).toBe("success");
    expect(mapPullRequest(withRollup("FAILURE"))!.pr.checkState).toBe("failure");
    expect(mapPullRequest(withRollup("PENDING"))!.pr.checkState).toBe("pending");
    expect(mapPullRequest(withRollup("ERROR"))!.pr.checkState).toBe("error");
    expect(mapPullRequest(withRollup(null))!.pr.checkState).toBe("none");
    expect(mapPullRequest(withRollup("WHATEVER"))!.pr.checkState).toBe("none");
  });
  it("does not trust a rollup that belongs to a different commit than the pull request's head (a force push in flight)", () => {
    const m = mapPullRequest(pr(1, { headRefOid: "aa".repeat(20) }))!; // the fixture's rollup is for "01"x20
    expect(m.pr.checkState).toBe("none");
    expect(m.checks).toEqual([]);
  });
  it("flags a truncated check list rather than pretending it is complete", () => {
    const base = pr(1);
    const node = base.headCommit!.nodes![0]!.commit!;
    node.statusCheckRollup = { state: "PENDING", contexts: { totalCount: 250, nodes: node.statusCheckRollup!.contexts!.nodes } };
    expect(mapPullRequest(base)!.pr).toMatchObject({ checkPartial: true, checkTotal: 250 });
  });
  it("clamps long text to the column sizes and caps the description at GitHub's limit", () => {
    const m = mapPullRequest(pr(1, { title: "t".repeat(900), body: "b".repeat(MAX_TEXT + 500), headRefName: "h".repeat(400) }))!;
    expect(m.pr.title).toHaveLength(500);
    expect(m.pr.body).toHaveLength(MAX_TEXT);
    expect(m.pr.headRef).toHaveLength(255);
  });
  it("refuses a node that lacks what a row cannot exist without", () => {
    for (const bad of [pr(1, { databaseId: null }), pr(1, { createdAt: "nonsense" }), pr(1, { updatedAt: null }), pr(1, { state: "UNKNOWN" }), pr(1, { title: null }), { ...pr(1), number: 0 }]) expect(mapPullRequest(bad)).toBeNull();
  });
});

describe("mapCheckContext", () => {
  it("maps check runs and commit statuses into one vocabulary", () => {
    expect(mapCheckContext({ __typename: "CheckRun", databaseId: 9, name: "build", status: "IN_PROGRESS", conclusion: null, startedAt: "2026-11-01T00:00:00Z" })).toMatchObject({ kind: "check_run", externalId: "9", name: "build", status: "in_progress", conclusion: null });
    expect(mapCheckContext({ __typename: "CheckRun", databaseId: 9, name: "build", status: "COMPLETED", conclusion: "TIMED_OUT" })).toMatchObject({ status: "completed", conclusion: "timed_out" });
    expect(mapCheckContext({ __typename: "CheckRun", databaseId: 9, name: "build", status: "WAITING" })).toMatchObject({ status: "queued" });
    expect(mapCheckContext({ __typename: "StatusContext", context: "ci/legacy", state: "PENDING" })).toMatchObject({ kind: "status", externalId: "ci/legacy", status: "pending", conclusion: null });
    expect(mapCheckContext({ __typename: "StatusContext", context: "ci/legacy", state: "FAILURE" })).toMatchObject({ status: "completed", conclusion: "failure" });
    expect(mapCheckContext({ __typename: "StatusContext", context: "ci/legacy", state: "ERROR" })).toMatchObject({ conclusion: "error" });
  });
  it("drops an entry it cannot identify", () => {
    expect(mapCheckContext(null)).toBeNull();
    expect(mapCheckContext({ __typename: "CheckRun", name: "x" })).toBeNull();
    expect(mapCheckContext({ __typename: "CheckRun", databaseId: 1 })).toBeNull();
    expect(mapCheckContext({ __typename: "StatusContext" })).toBeNull();
  });
});

describe("mapComment", () => {
  const base = { id: 10, body: "hello", user: { login: "Frank", id: 6, type: "User" }, created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-02T00:00:00Z" };
  it("maps a conversation comment with no code location", () => {
    expect(mapComment("issue", { ...base, path: "ignored.ts", line: 4, position: 1 })).toMatchObject({ kind: "issue", githubId: BigInt(10), path: null, line: null, outdated: false, authorLogin: "Frank" });
  });
  it("maps an inline review comment with its place on the diff, its thread parent and its commit", () => {
    const m = mapComment("review", { ...base, pull_request_review_id: 77, in_reply_to_id: 9, path: "src/a.ts", line: 12, original_line: 10, start_line: 11, side: "RIGHT", position: 3, commit_id: "c1", original_commit_id: "c0", diff_hunk: "@@ -1 +1 @@" })!;
    expect(m).toMatchObject({ kind: "review", reviewGithubId: BigInt(77), inReplyToGithubId: BigInt(9), path: "src/a.ts", line: 12, originalLine: 10, startLine: 11, side: "RIGHT", commitSha: "c1", originalCommitSha: "c0", diffHunk: "@@ -1 +1 @@", outdated: false });
  });
  it("marks a review comment outdated when GitHub no longer gives it a line on the current diff (even if it still carries a position, as seen on real data), and rejects a made-up side", () => {
    expect(mapComment("review", { ...base, path: "a.ts", line: null, original_line: 4, position: 7, side: "RIGHT" })).toMatchObject({ outdated: true, line: null, originalLine: 4 });
    expect(mapComment("review", { ...base, path: "a.ts", line: 4, original_line: 4, position: null, side: "RIGHT" })).toMatchObject({ outdated: false, line: 4 });
    expect(mapComment("review", { ...base, path: "a.ts", line: null, original_line: 4, position: null, side: "SIDEWAYS" })).toMatchObject({ outdated: true, side: null, line: null, originalLine: 4 });
  });
  it("copes with a deleted author, and refuses rows without an id or a date", () => {
    expect(mapComment("issue", { ...base, user: null })).toMatchObject({ authorLogin: null, authorGithubId: null });
    expect(mapComment("issue", { ...base, id: undefined })).toBeNull();
    expect(mapComment("issue", { ...base, created_at: "nope" })).toBeNull();
  });
});

describe("mapActor", () => {
  it("lower-cases the login for matching and keeps the numeric id and type", () => {
    expect(mapActor({ login: "MiXeD", __typename: "User", databaseId: 5 })).toEqual({ login: "MiXeD", key: "mixed", githubId: BigInt(5), type: "User" });
    expect(mapActor(null)).toEqual({ login: null, key: null, githubId: null, type: null });
    expect(mapActor({ login: "x", __typename: "Weird" }).type).toBeNull();
  });
});

describe("deriveReviewState", () => {
  const r = (who: string, state: string, day: number) => ({ authorLogin: who, state, submittedAt: new Date(Date.UTC(2026, 10, day)) });
  it("uses each reviewer's newest decisive review: an approval after a change request wins, a change request after an approval wins", () => {
    expect(deriveReviewState([r("a", "CHANGES_REQUESTED", 1), r("a", "APPROVED", 2)])).toBe("approved");
    expect(deriveReviewState([r("a", "APPROVED", 1), r("a", "CHANGES_REQUESTED", 2)])).toBe("changes_requested");
  });
  it("any outstanding change request blocks approvals from others", () => {
    expect(deriveReviewState([r("a", "APPROVED", 1), r("b", "CHANGES_REQUESTED", 1)])).toBe("changes_requested");
  });
  it("a dismissed review clears that reviewer's decision; plain comments do not decide", () => {
    expect(deriveReviewState([r("a", "CHANGES_REQUESTED", 1), r("a", "DISMISSED", 2)])).toBe("none");
    expect(deriveReviewState([r("a", "APPROVED", 1), r("a", "COMMENTED", 2)])).toBe("approved");
    expect(deriveReviewState([r("a", "COMMENTED", 1)])).toBe("commented");
    expect(deriveReviewState([r("a", "PENDING", 1)])).toBe("none");
    expect(deriveReviewState([])).toBe("none");
  });
  it("matches reviewers case-insensitively and copes with a deleted reviewer account", () => {
    expect(deriveReviewState([r("Bob", "CHANGES_REQUESTED", 1), r("bob", "APPROVED", 2)])).toBe("approved");
    expect(deriveReviewState([{ authorLogin: null, state: "APPROVED", submittedAt: null }])).toBe("approved");
  });
});

