import { describe, expect, it } from "vitest";
import { buildThreads, buildConversation, type CommentRowIn, type ReviewRowIn } from "./conversation";

const D = (day: number, h = 0) => new Date(Date.UTC(2026, 10, day, h));
const pr = { createdAt: D(1), authorLogin: "Alice", authorType: "User", body: "The description" };
const review = (id: number, over: Partial<ReviewRowIn> = {}): ReviewRowIn => ({ githubId: BigInt(id), authorLogin: "Eve", authorType: "User", state: "COMMENTED", body: null, commitSha: "abc1234567", submittedAt: D(3), ...over });
const comment = (id: number, over: Partial<CommentRowIn> = {}): CommentRowIn => ({
  kind: "issue", githubId: BigInt(id), reviewGithubId: null, inReplyToGithubId: null, path: null, line: null, originalLine: null, startLine: null, side: null, commitSha: null, originalCommitSha: null,
  diffHunk: null, outdated: false, body: `comment ${id}`, authorLogin: "Bob", authorType: "User", createdAtSrc: D(2), deletedAt: null, ...over,
});
const inline = (id: number, over: Partial<CommentRowIn> = {}) => comment(id, { kind: "review", path: "src/a.ts", line: 10, originalLine: 10, side: "RIGHT", commitSha: "c1", originalCommitSha: "c1", diffHunk: "@@ -1 +1 @@", ...over });
const kinds = (e: ReturnType<typeof buildConversation>) => e.map((x) => x.type + (x.type === "comment" ? `:${x.comment.githubId}` : x.type === "review" ? `:${x.review.githubId}` : x.type === "thread" ? `:${x.thread.rootId}` : ""));

describe("buildConversation", () => {
  it("starts with the description, then orders everything by time (comments, reviews, standalone inline threads)", () => {
    const e = buildConversation(pr, [review(10, { state: "APPROVED", submittedAt: D(5) })], [comment(1, { createdAtSrc: D(4) }), comment(2, { createdAtSrc: D(2) }), inline(3, { createdAtSrc: D(3), reviewGithubId: BigInt(999) })]);
    expect(kinds(e)).toEqual(["description", "comment:2", "thread:3", "comment:1", "review:10"]);
    expect(e[0]).toMatchObject({ type: "description", body: "The description", author: { login: "Alice", isBot: false } });
  });
  it("breaks ties by kind and id so the order is stable", () => {
    const same = D(2);
    const e = buildConversation(pr, [], [comment(5, { createdAtSrc: same }), comment(4, { createdAtSrc: same })]);
    expect(kinds(e)).toEqual(["description", "comment:4", "comment:5"]);
  });
  it("puts the inline comments of a review under that review, in threads with their replies in order, preserving the parent-child relationship", () => {
    const e = buildConversation(pr, [review(10, { body: "Some notes", submittedAt: D(3) }), review(11, { submittedAt: D(4) })], [
      inline(100, { reviewGithubId: BigInt(10), createdAtSrc: D(3) }),
      inline(101, { reviewGithubId: BigInt(11), inReplyToGithubId: BigInt(100), createdAtSrc: D(4), body: "a reply" }),
      inline(102, { reviewGithubId: BigInt(10), path: "src/b.ts", createdAtSrc: D(3, 1) }),
      inline(103, { reviewGithubId: BigInt(12), inReplyToGithubId: BigInt(100), createdAtSrc: D(4, 2), body: "a later reply" }),
    ]);
    const rev = e.find((x) => x.type === "review")!;
    if (rev.type !== "review") throw new Error("review expected");
    expect(rev.review.githubId).toBe("10");
    expect(rev.threads.map((t) => t.rootId)).toEqual(["100", "102"]);
    expect(rev.threads[0].comments.map((c) => [c.githubId, c.body])).toEqual([["100", "comment 100"], ["101", "a reply"], ["103", "a later reply"]]);
    // review 11 only held the reply: it says nothing of its own, so it is not an event
    expect(kinds(e)).toEqual(["description", "review:10"]);
  });
  it("keeps a thread whose review we do not hold, as a standalone thread at the time of its first comment", () => {
    const e = buildConversation(pr, [], [inline(7, { reviewGithubId: BigInt(555), createdAtSrc: D(6) }), inline(8, { reviewGithubId: BigInt(556), inReplyToGithubId: BigInt(7), createdAtSrc: D(7) })]);
    expect(kinds(e)).toEqual(["description", "thread:7"]);
    expect(e[1].type === "thread" && e[1].thread.comments.map((c) => c.githubId)).toEqual(["7", "8"]);
  });
  it("a reply whose parent we do not hold starts its own thread; a reply chain is followed to its root", () => {
    const orphan = buildConversation(pr, [], [inline(20, { inReplyToGithubId: BigInt(19), createdAtSrc: D(3) })]);
    expect(kinds(orphan)).toEqual(["description", "thread:20"]);
    const chain = buildConversation(pr, [], [inline(30, { createdAtSrc: D(3) }), inline(31, { inReplyToGithubId: BigInt(30), createdAtSrc: D(4) }), inline(32, { inReplyToGithubId: BigInt(31), createdAtSrc: D(5) })]);
    expect(kinds(chain)).toEqual(["description", "thread:30"]);
    expect(chain[1].type === "thread" && chain[1].thread.comments).toHaveLength(3);
  });
  it("carries each comment's code location exactly as GitHub gave it: path, line, side, commit, and whether it is outdated (never a guessed line)", () => {
    const e = buildConversation(pr, [], [inline(1, { line: null, originalLine: 12, side: "LEFT", outdated: true, commitSha: "new", originalCommitSha: "old", startLine: 10 })]);
    const t = e[1];
    if (t.type !== "thread") throw new Error("thread expected");
    expect(t.thread.location).toEqual({ path: "src/a.ts", line: null, originalLine: 12, startLine: 10, side: "LEFT", commitSha: "new", originalCommitSha: "old", outdated: true });
  });
  it("treats a comment with no line as outdated even when a stored row says otherwise (rows synchronised before the rule was corrected)", () => {
    const e = buildConversation(pr, [], [inline(1, { line: null, originalLine: 12, outdated: false })]);
    const t = e[1];
    if (t.type !== "thread") throw new Error("thread expected");
    expect(t.thread.location).toMatchObject({ line: null, originalLine: 12, outdated: true });
  });
  it("shows approvals and change requests even without text, but not empty comment-only reviews, and never a pending draft", () => {
    const e = buildConversation(pr, [review(1, { state: "APPROVED", submittedAt: D(3) }), review(2, { state: "CHANGES_REQUESTED", submittedAt: D(4) }), review(3, { state: "COMMENTED", body: null, submittedAt: D(5) }), review(4, { state: "PENDING", body: "draft", submittedAt: D(6) }), review(5, { state: "DISMISSED", submittedAt: D(7) }), review(6, { state: "COMMENTED", body: "has text", submittedAt: D(8) })], []);
    expect(kinds(e)).toEqual(["description", "review:1", "review:2", "review:5", "review:6"]);
  });
  it("dates a review by its submission, or by its first inline comment when GitHub gave no time", () => {
    const e = buildConversation(pr, [review(9, { submittedAt: null, state: "COMMENTED" })], [inline(1, { reviewGithubId: BigInt(9), createdAtSrc: D(9) })]);
    expect(e[1]).toMatchObject({ type: "review", at: D(9).toISOString() });
    expect(kinds(buildConversation(pr, [review(9, { submittedAt: null, body: "x" })], []))).toEqual(["description"]); // no time at all: not invented
  });
  it("marks bots, tolerates deleted accounts, and keeps a deleted comment as a tombstone without its text", () => {
    const e = buildConversation(pr, [], [comment(1, { authorLogin: "dependabot", authorType: "Bot" }), comment(2, { authorLogin: null, authorType: null, body: null, createdAtSrc: D(3) }), comment(3, { deletedAt: D(8), body: "secret text", createdAtSrc: D(4) })]);
    expect(e[1]).toMatchObject({ type: "comment", comment: { author: { login: "dependabot", isBot: true } } });
    expect(e[2]).toMatchObject({ type: "comment", comment: { author: { login: null, isBot: false } } });
    expect(e[3]).toMatchObject({ type: "comment", comment: { deleted: true, body: null } });
    expect(JSON.stringify(e)).not.toContain("secret text");
  });
  it("copes with an empty description and nothing else", () => {
    expect(buildConversation({ ...pr, body: null }, [], [])).toEqual([{ type: "description", at: D(1).toISOString(), author: { login: "Alice", isBot: false }, body: null }]);
  });
});

describe("buildThreads", () => {
  it("groups replies under their root, ignores conversation comments, and matches what the conversation shows", () => {
    const rows = [comment(1), inline(2, { createdAtSrc: D(3) }), inline(3, { inReplyToGithubId: BigInt(2), createdAtSrc: D(4) }), inline(4, { createdAtSrc: D(5) })];
    const threads = buildThreads(rows).map((t) => t.thread);
    expect(threads.map((t) => t.comments.map((c) => c.githubId))).toEqual([["2", "3"], ["4"]]);
    expect(buildConversation(pr, [], rows).flatMap((e) => (e.type === "thread" ? [e.thread] : []))).toEqual(threads);
  });
});
