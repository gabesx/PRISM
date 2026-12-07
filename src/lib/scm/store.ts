import { syncDb } from "@/lib/db";
import { mapPooledSettled } from "@/lib/dbPool";
import type { NormalizedScmEvent } from "./types";

const PRISMA_REGEN_HINT =
  "SCM Prisma models are unavailable at runtime. Run `npx prisma generate`, then restart the dev server.";

// Postgres text columns reject NUL (\u0000); unpaired UTF-16 surrogates (from a
// half-captured emoji in a PR title) break Prisma's arg serialization with an
// "unexpected end of hex escape" error. Scrub both so one odd title can't fail
// the write.
function clean<T extends string | null | undefined>(value: T): T {
  if (value == null) return value;
  return value
    .replace(/\u0000/g, "")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, "\uFFFD")
    .replace(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD") as T;
}

export async function persistScmEvents(events: NormalizedScmEvent[]): Promise<number> {
  const prismaAny = syncDb() as unknown as Record<string, unknown>;
  const hasScmRepository = typeof (prismaAny.scmRepository as { upsert?: unknown } | undefined)?.upsert === "function";
  const hasScmActivity = typeof (prismaAny.scmActivity as { upsert?: unknown } | undefined)?.upsert === "function";
  if (!hasScmRepository || !hasScmActivity) {
    throw new Error(PRISMA_REGEN_HINT);
  }

  // 1. Upsert each distinct repo once (was once per event — ~58 vs ~2800 writes).
  const repoIdByKey = new Map<string, number>();
  const distinctRepos = new Map<string, NormalizedScmEvent>();
  for (const e of events) {
    const key = `${e.provider}:${e.repositoryExternalId}`;
    if (!distinctRepos.has(key)) distinctRepos.set(key, e);
  }
  for (const [key, e] of distinctRepos) {
    const orgPath = e.repositoryFullName.split("/").slice(0, -1).join("/") || e.repositoryFullName;
    const repo = await syncDb().scmRepository.upsert({
      where: { provider_externalId: { provider: e.provider, externalId: e.repositoryExternalId } },
      update: { orgPath: clean(orgPath), fullName: clean(e.repositoryFullName), webUrl: clean(e.repositoryWebUrl), defaultBranch: clean(e.repositoryDefaultBranch), isArchived: e.repositoryArchived },
      create: { provider: e.provider, externalId: e.repositoryExternalId, orgPath: clean(orgPath), fullName: clean(e.repositoryFullName), webUrl: clean(e.repositoryWebUrl), defaultBranch: clean(e.repositoryDefaultBranch), isArchived: e.repositoryArchived },
      select: { id: true },
    });
    repoIdByKey.set(key, repo.id);
  }

  // 2. Upsert activities with a bounded fan-out (was fully sequential, then a
  // flat 12 — wider than the 10-connection pool, so a sync starved every other
  // query in the process; see mapPooledSettled). Each event has a distinct
  // (provider, kind, externalId), so parallel writes never touch the same row.
  // Failures are isolated per row so one bad record can't abort the whole sync.
  let written = 0;
  let failed = 0;
  let firstError: unknown = null;
  const writeOne = async (event: NormalizedScmEvent) => {
    const repoId = repoIdByKey.get(`${event.provider}:${event.repositoryExternalId}`)!;
    const common = {
      state: clean(event.state),
      title: clean(event.title),
      url: clean(event.url),
      authorEmail: clean(event.authorEmail?.toLowerCase() ?? null),
      authorName: clean(event.authorName),
      authorHandle: clean(event.authorHandle),
      occurredAt: new Date(event.occurredAt),
      metadata: event.metadata ? clean(JSON.stringify(event.metadata)) : null,
    };
    if (!event.externalId) {
      await syncDb().scmActivity.create({
        data: { provider: event.provider, repositoryId: repoId, externalId: null, kind: event.kind, ...common },
      });
    } else {
      await syncDb().scmActivity.upsert({
        where: { provider_kind_externalId: { provider: event.provider, kind: event.kind, externalId: event.externalId } },
        update: { repositoryId: repoId, ...common },
        create: { provider: event.provider, repositoryId: repoId, externalId: event.externalId, kind: event.kind, ...common },
      });
    }
  };
  for (const r of await mapPooledSettled(events, writeOne)) {
    if (r.status === "fulfilled") written++;
    else {
      failed++;
      if (firstError == null) firstError = r.reason;
    }
  }
  if (failed > 0) {
    console.warn(
      `[scm-store] ${failed} of ${events.length} activity write(s) failed; first error:`,
      (firstError as Error)?.message ?? firstError
    );
  }
  return written;
}
