// The conversation of a pull request, as GitHub shows it: the description, then conversation comments, reviews (with the inline threads that belong
// to them) and standalone inline threads, in the order they happened. Pure: built from stored rows only. NOTHING is invented: events PRISM has not
// synchronised (label changes, assignments, pushes, merges as timeline entries) are not shown, and the page says so.

export type Author = { login: string | null; isBot: boolean };
export type Location = {
  path: string | null;
  line: number | null;
  originalLine: number | null;
  startLine: number | null;
  side: "LEFT" | "RIGHT" | null;
  commitSha: string | null;
  originalCommitSha: string | null;
  outdated: boolean;
};
export type ThreadComment = {
  githubId: string;
  author: Author;
  body: string | null;
  deleted: boolean;
  createdAt: string;
  location: Location;
  diffHunk: string | null;
};
export type Thread = { rootId: string; location: Location; diffHunk: string | null; comments: ThreadComment[] };
export type ReviewEvent = { githubId: string; author: Author; state: string; body: string | null; commitSha: string | null };
export type TimelineEvent =
  | { type: "description"; at: string; author: Author; body: string | null }
  | { type: "comment"; at: string; comment: ThreadComment }
  | { type: "review"; at: string; review: ReviewEvent; threads: Thread[] }
  | { type: "thread"; at: string; thread: Thread };

export type PrInput = { createdAt: Date; authorLogin: string | null; authorType: string | null; body: string | null };
export type ReviewRowIn = { githubId: bigint; authorLogin: string | null; authorType: string | null; state: string; body: string | null; commitSha: string | null; submittedAt: Date | null };
export type CommentRowIn = {
  kind: string; githubId: bigint; reviewGithubId: bigint | null; inReplyToGithubId: bigint | null; path: string | null; line: number | null; originalLine: number | null; startLine: number | null; side: string | null;
  commitSha: string | null; originalCommitSha: string | null; diffHunk: string | null; outdated: boolean; body: string | null; authorLogin: string | null; authorType: string | null; createdAtSrc: Date; deletedAt: Date | null;
};

const author = (login: string | null, type: string | null): Author => ({ login, isBot: type === "Bot" });

function toComment(c: CommentRowIn): ThreadComment {
  return {
    githubId: c.githubId.toString(), author: author(c.authorLogin, c.authorType), body: c.deletedAt ? null : c.body, deleted: c.deletedAt !== null, createdAt: c.createdAtSrc.toISOString(), diffHunk: c.deletedAt ? null : c.diffHunk,
    location: { path: c.path, line: c.line, originalLine: c.originalLine, startLine: c.startLine, side: c.side === "LEFT" || c.side === "RIGHT" ? c.side : null, commitSha: c.commitSha, originalCommitSha: c.originalCommitSha, outdated: c.outdated || c.line === null },
  };
}

const byTime = (a: { createdAtSrc: Date; githubId: bigint }, b: { createdAtSrc: Date; githubId: bigint }) => a.createdAtSrc.getTime() - b.createdAtSrc.getTime() || (a.githubId < b.githubId ? -1 : a.githubId > b.githubId ? 1 : 0);

export type BuiltThread = { root: CommentRowIn; thread: Thread };

/** The inline review comments as threads, in the order they were started. Conversation comments among the rows are ignored. */
export function buildThreads(comments: CommentRowIn[]): BuiltThread[] {
  // Inline comments -> threads. A reply points at the root of its thread (GitHub flattens threads to one level); a reply whose root we do not hold starts its own thread.
  const review = comments.filter((x) => x.kind === "review").sort(byTime);
  const byId = new Map(review.map((c) => [c.githubId.toString(), c]));
  const rootOf = (c: CommentRowIn): CommentRowIn => {
    let cur = c;
    for (let i = 0; i < 50 && cur.inReplyToGithubId !== null; i++) {
      const parent = byId.get(cur.inReplyToGithubId.toString());
      if (!parent) break;
      cur = parent;
    }
    return cur;
  };
  const threads = new Map<string, { root: CommentRowIn; rows: CommentRowIn[] }>();
  for (const c of review) {
    const root = rootOf(c);
    const key = root.githubId.toString();
    const t = threads.get(key) ?? { root, rows: [] };
    t.rows.push(c);
    threads.set(key, t);
  }
  const toThread = (t: { root: CommentRowIn; rows: CommentRowIn[] }): Thread => {
    const rootComment = toComment(t.root);
    return { rootId: t.root.githubId.toString(), location: rootComment.location, diffHunk: rootComment.diffHunk, comments: t.rows.sort(byTime).map(toComment) };
  };
  return [...threads.values()].map((t) => ({ root: t.root, thread: toThread(t) }));
}

export function buildConversation(pr: PrInput, reviews: ReviewRowIn[], comments: CommentRowIn[]): TimelineEvent[] {
  const events: { sort: number; order: number; id: bigint; event: TimelineEvent }[] = [];
  events.push({ sort: pr.createdAt.getTime(), order: 0, id: BigInt(0), event: { type: "description", at: pr.createdAt.toISOString(), author: author(pr.authorLogin, pr.authorType), body: pr.body } });

  for (const c of comments.filter((x) => x.kind === "issue").sort(byTime)) {
    events.push({ sort: c.createdAtSrc.getTime(), order: 1, id: c.githubId, event: { type: "comment", at: c.createdAtSrc.toISOString(), comment: toComment(c) } });
  }

  const threads = buildThreads(comments);
  const reviewIds = new Set(reviews.map((r) => r.githubId.toString()));
  const attached = new Map<string, Thread[]>();
  const standalone: BuiltThread[] = [];
  for (const t of threads) {
    const rid = t.root.reviewGithubId?.toString();
    if (rid && reviewIds.has(rid)) attached.set(rid, [...(attached.get(rid) ?? []), t.thread]);
    else standalone.push(t);
  }
  for (const r of reviews) {
    if (r.state === "PENDING") continue; // a pending review is the author's draft: GitHub shows it to nobody else
    const ts = attached.get(r.githubId.toString()) ?? [];
    // A review with no text and no inline comments says nothing (typically the container of a reply): it is not an event.
    if (!r.body && ts.length === 0 && r.state !== "APPROVED" && r.state !== "CHANGES_REQUESTED" && r.state !== "DISMISSED") continue;
    const firstInline = ts[0]?.comments[0];
    const at = r.submittedAt ?? (firstInline ? new Date(firstInline.createdAt) : null);
    if (!at) continue;
    events.push({ sort: at.getTime(), order: 2, id: r.githubId, event: { type: "review", at: at.toISOString(), review: { githubId: r.githubId.toString(), author: author(r.authorLogin, r.authorType), state: r.state, body: r.body, commitSha: r.commitSha }, threads: ts.sort((a, b) => a.comments[0].createdAt.localeCompare(b.comments[0].createdAt)) } });
  }
  for (const s of standalone) events.push({ sort: s.root.createdAtSrc.getTime(), order: 3, id: s.root.githubId, event: { type: "thread", at: s.root.createdAtSrc.toISOString(), thread: s.thread } });

  return events.sort((a, b) => a.sort - b.sort || a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((e) => e.event);
}
