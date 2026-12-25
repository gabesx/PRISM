import { syncDb } from "@/lib/db";
import { notifyOfChange } from "./notify";
import { deriveReviewState, type CommentRow, type MappedPullRequest } from "./mapper";

// Idempotent writes of synchronised pull request data. Everything here can be run twice, in any order, with the same or older data, and
// converge on what GitHub last said (on the background connection pool, so a long pass never takes a connection a page needs):
//   * a pull request row is only overwritten by data at least as new as what it holds (updated_at_src never moves backwards);
//   * labels, people and the check set are REPLACED by what GitHub reported (a removed label really goes);
//   * reviews and comments are keyed by GitHub's own ids; a comment GitHub stops returning becomes a tombstone, not a gap.

export type UpsertResult = { id: number; created: boolean; stale: boolean; headChanged: boolean; updatedAtChanged: boolean };

export async function upsertPullRequest(repositoryId: number, m: MappedPullRequest, now: Date = new Date()): Promise<UpsertResult> {
  return syncDb().$transaction(
    async (tx) => {
      // The queue worker and an hourly pass can hold the same pull request at once. One at a time: otherwise both could create it (the loser fails its whole
      // pass), or the older copy could be the last to commit. Released with the transaction.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${repositoryId}::int, ${m.pr.number}::int)`;
      const existing = await tx.prismPullRequest.findUnique({ where: { repositoryId_number: { repositoryId, number: m.pr.number } }, select: { id: true, updatedAtSrc: true, headSha: true, checkState: true } });
      // Older than what we hold (an out-of-order read): keep the newer row. Equal is applied, because check results change without the PR's own
      // timestamp moving.
      if (existing && m.pr.updatedAtSrc.getTime() < existing.updatedAtSrc.getTime()) {
        return { id: existing.id, created: false, stale: true, headChanged: false, updatedAtChanged: false };
      }
      const data = { ...m.pr, syncedAt: now };
      const row = existing
        ? await tx.prismPullRequest.update({ where: { id: existing.id }, data, select: { id: true } })
        : await tx.prismPullRequest.create({ data: { repositoryId, ...data }, select: { id: true } });
      const id = row.id;

      await tx.prismPrLabel.deleteMany({ where: { pullRequestId: id, name: { notIn: m.labels.map((l) => l.name) } } });
      if (m.labels.length) await tx.prismPrLabel.createMany({ data: m.labels.map((l) => ({ pullRequestId: id, ...l })), skipDuplicates: true });
      for (const l of m.labels) await tx.prismPrLabel.updateMany({ where: { pullRequestId: id, name: l.name }, data: { color: l.color } });

      await tx.prismPrPerson.deleteMany({ where: { pullRequestId: id, NOT: m.people.map((p) => ({ role: p.role, loginKey: p.loginKey })) } });
      const added = m.people.length ? await tx.prismPrPerson.createManyAndReturn({ data: m.people.map((p) => ({ pullRequestId: id, ...p })), skipDuplicates: true, select: { id: true, role: true, githubId: true } }) : [];

      for (const r of m.reviews) {
        await tx.prismPrReview.upsert({
          where: { pullRequestId_githubId: { pullRequestId: id, githubId: r.githubId } },
          create: { pullRequestId: id, ...r },
          update: { state: r.state, body: r.body, commitSha: r.commitSha, submittedAt: r.submittedAt, authorLogin: r.authorLogin, authorGithubId: r.authorGithubId, authorType: r.authorType },
        });
      }

      const held = await tx.prismPrReview.findMany({ where: { pullRequestId: id }, select: { authorLogin: true, state: true, submittedAt: true } });
      await tx.prismPullRequest.update({ where: { id }, data: { reviewState: deriveReviewState(held) } });

      // The check set of the head commit is replaced as a whole (check runs and statuses of a commit are always read together).
      if (m.pr.headSha) {
        await tx.prismCheck.deleteMany({ where: { repositoryId, headSha: m.pr.headSha } });
        if (m.checks.length) await tx.prismCheck.createMany({ data: m.checks.map((c) => ({ repositoryId, headSha: m.pr.headSha as string, ...c, syncedAt: now })), skipDuplicates: true });
      }
      await notifyOfChange(tx, { id, repositoryId, before: existing, added }, m, now);
      return { id, created: !existing, stale: false, headChanged: !!existing && existing.headSha !== m.pr.headSha, updatedAtChanged: !existing || existing.updatedAtSrc.getTime() !== m.pr.updatedAtSrc.getTime() };
    },
    { timeout: 30_000, maxWait: 10_000 }
  );
}

/**
 * Store the conversation of a pull request. `complete` says the whole list was read (not cut short by a page cap): only then is a comment that is
 * missing from it treated as deleted on GitHub.
 */
export async function upsertConversation(
  pullRequestId: number,
  streams: { issue: { rows: CommentRow[]; complete: boolean }; review: { rows: CommentRow[]; complete: boolean } },
  now: Date = new Date()
): Promise<{ written: number; tombstoned: number }> {
  return syncDb().$transaction(
    async (tx) => {
      let written = 0;
      let tombstoned = 0;
      for (const kind of ["issue", "review"] as const) {
        const { rows, complete } = streams[kind];
        const existing = await tx.prismPrComment.findMany({ where: { pullRequestId, kind }, select: { id: true, githubId: true, updatedAtSrc: true, deletedAt: true } });
        const byId = new Map(existing.map((e) => [e.githubId.toString(), e]));
        const fresh = rows.filter((r) => !byId.has(r.githubId.toString()));
        if (fresh.length) {
          await tx.prismPrComment.createMany({ data: fresh.map((r) => ({ pullRequestId, ...r })), skipDuplicates: true });
          written += fresh.length;
        }
        for (const r of rows) {
          const e = byId.get(r.githubId.toString());
          if (!e) continue;
          // an older copy never replaces a newer one; a comment that came back after a tombstone is restored
          if (r.updatedAtSrc.getTime() >= e.updatedAtSrc.getTime() || e.deletedAt) {
            await tx.prismPrComment.update({ where: { id: e.id }, data: { ...r, deletedAt: null } });
            written++;
          }
        }
        if (complete) {
          const seen = new Set(rows.map((r) => r.githubId.toString()));
          const gone = existing.filter((e) => !seen.has(e.githubId.toString()) && !e.deletedAt).map((e) => e.id);
          if (gone.length) {
            await tx.prismPrComment.updateMany({ where: { id: { in: gone } }, data: { deletedAt: now, body: null, diffHunk: null } });
            tombstoned += gone.length;
          }
        }
      }
      await tx.prismPullRequest.update({ where: { id: pullRequestId }, data: { conversationSyncedAt: now } });
      return { written, tombstoned };
    },
    { timeout: 60_000, maxWait: 10_000 }
  );
}

/** GitHub no longer has this pull request (transferred or removed): drop the local copy and everything that hangs off it. */
export async function removePullRequest(repositoryId: number, number: number): Promise<boolean> {
  const r = await syncDb().prismPullRequest.deleteMany({ where: { repositoryId, number } });
  return r.count > 0;
}
