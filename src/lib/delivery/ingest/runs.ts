import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getGithubCreds, type GithubCreds } from "@/lib/scm/github";
import { deliveryEnabled } from "../access";
import { DATASETS, type Dataset } from "../types";
import { isUnavailable, type Plan, type Window } from "./contracts";
import { BudgetExhausted, GithubClient, GithubHttpError, RateLimitPause, type FetchLike } from "./githubClient";
import { resolveAdapter } from "./registry";
import { getCoverage, storeCommits, storeCompareRange, storeDeployment, storePipelineRun, storePullRequest, successPairs, upsertCoverage, type CoveragePatch } from "./store";

// Manual, bounded ingestion runs (modelled on src/lib/performance/historyBackfill.ts). NOTHING here is scheduled: no cron, no timer, no
// startup hook. A run exists only because an authorised person called startRun, and it stops by itself when it is done or out of budget.
//
// Lifecycle (delivery_sync_runs.status): running -> completed | paused | failed. dry_run_done is a dry run (a plan, one request at most).
//  * The schema has no pause_reason, stop_requested or owner column, so those live in the checkpoint JSON (merged with `||`, so a page
//    checkpoint never clobbers a pending stop request). checkpoint = { owner, phase, cursor, oldestAt, stopRequested, pauseReason, retryAfter }.
//  * `stop` is final but the schema has no "stopped" status: a stopped run is stored as failed with last_error "Stopped by an administrator."
//    and pauseReason "stopped"; it cannot be resumed. `pause` leaves it paused and resumable.
//  * One running run per dataset+repository: the partial unique index delivery_sync_runs_one_running; a violation becomes a friendly 409.
//  * Ownership: every (re)start stamps a fresh owner token in the checkpoint; the worker's heartbeat, checkpoint and finish writes are all
//    conditional on it. A worker that lost the run (it went stale and someone resumed it) writes nothing and exits, so a stale-heartbeat resume
//    can never double-run. Resume itself is one conditional UPDATE (paused, or running with heartbeat older than HEARTBEAT_STALE_MS), so two
//    concurrent resumes cannot both win.
//  * Budget: requestBudget counts HTTP requests (retries included) of one stretch of work; a resume gets a fresh allowance, counters keep
//    lifetime totals. Exhausting it PAUSES the run (pauseReason request_budget). The page being processed is not checkpointed, so a resume
//    re-reads it (idempotent writes make that safe).
//  * Rate limit: if GitHub asks to wait longer than maxWaitMs the run pauses with pauseReason rate_limited (retryAfter in the checkpoint);
//    shorter waits are slept through by the client's retry/backoff.
//  * Isolation: one item (PR, run, deployment) failing records itemErrors and the run continues. A failed PAGE pauses the run with the
//    error (pauseReason error) so it can be retried; 401/403/404 on a page is fatal (failed). At most CONCURRENCY items in flight; the
//    stop flag and heartbeat are checked before every item.
//
// COVERAGE after every run (delivery_source_coverage, scope repo:<id>):
//   complete     the whole window was fetched, no item failed, nothing truncated (last_success_at set; covered_from/to = window)
//   partial      something was fetched but not provably all of it: items failed, a nested connection or a result cap truncated, or the run
//                paused/stopped (covered range = the part reached; for a newest-first walk [oldest source time reached, window end])
//   failed       the last attempt hit a fatal error; earlier covered range and last_success_at are kept
//   unavailable  the provider/dataset is contract-only: nothing was or can be fetched
//   A paused run never downgrades an existing complete coverage that already spans the window: only last_attempt_at and note change.
// Compare-range (deployed commit association) trouble is reported in counters/note but does not turn deployment coverage partial.

export const DEFAULT_REQUEST_BUDGET = 200;
export const MAX_REQUEST_BUDGET = 5000;
export const HEARTBEAT_STALE_MS = 120_000;
export const CONCURRENCY = 4;
export const MAX_WINDOW_DAYS = 366;
const COMMIT_CHUNK = 25;
const MAX_NOTES = 20;

export class IngestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export type Counters = {
  requests: number; pages: number;
  /** Items processed (a replayed item counts again); the *New counters count only rows that did not exist before. */
  items: number; itemsNew: number; eventsNew: number; commitsNew: number; linksNew: number; jobsNew: number; statusesNew: number; compareRanges: number;
  itemErrors: number; compareErrors: number; compareTruncated: number; truncated: number;
  notes: string[];
  plan?: Plan; unavailable?: string;
};
const emptyCounters = (): Counters => ({ requests: 0, pages: 0, items: 0, itemsNew: 0, eventsNew: 0, commitsNew: 0, linksNew: 0, jobsNew: 0, statusesNew: 0, compareRanges: 0, itemErrors: 0, compareErrors: 0, compareTruncated: 0, truncated: 0, notes: [] });

type Checkpoint = { owner?: string; phase?: "walk" | "compare"; cursor?: string | null; oldestAt?: string | null; stopRequested?: "pause" | "stop" | null; pauseReason?: string | null; retryAfter?: string | null };

export type Deps = {
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  random?: () => number;
  /** Credentials; undefined = read them with getGithubCreds(). */
  creds?: GithubCreds | null;
  maxWaitMs?: number;
  /** Tests: resolve startRun/resumeRun only after the run settled. */
  awaitCompletion?: boolean;
};

export type StartInput = { dataset: string; repositoryId: number; from: Date; to: Date; mode: string; requestBudget?: number; userId: number | null };
export type StartResult = { id: number; status: string; counters: Counters; unavailable?: string };

const isUnique = (e: unknown) => (e as { code?: string })?.code === "P2002" || /23505|duplicate key|unique/i.test(String((e as Error)?.message ?? e));
const clampBudget = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.min(Math.floor(v), MAX_REQUEST_BUDGET) : DEFAULT_REQUEST_BUDGET);
const ALREADY = "An ingestion run is already running for this dataset and repository. Pause or stop it first.";

/** Audit rows describe the scope of the run, never credentials or provider content. A failed audit write never fails a run. */
const audit = (userId: number | null, action: string, runId: number, details: Record<string, unknown>) =>
  prisma.auditLog.create({ data: { userId, action, category: "delivery", resourceType: "delivery_sync_run", resourceId: String(runId), details: JSON.stringify(details) } }).then(() => undefined, () => undefined);

const asJson = (v: unknown) => v as Prisma.InputJsonValue;

export function validateStart(i: StartInput): { dataset: Dataset; from: Date; to: Date; mode: "execute" | "dry_run"; budget: number } {
  if (!(DATASETS as readonly string[]).includes(i.dataset)) throw new IngestError(422, `dataset must be one of ${DATASETS.join(", ")}.`);
  if (!Number.isInteger(i.repositoryId) || i.repositoryId < 1) throw new IngestError(422, "repositoryId must be a positive integer.");
  if (i.mode !== "execute" && i.mode !== "dry_run") throw new IngestError(422, "mode must be execute or dry_run.");
  if (!(i.from instanceof Date) || !(i.to instanceof Date) || Number.isNaN(i.from.getTime()) || Number.isNaN(i.to.getTime()) || i.to <= i.from) throw new IngestError(422, "from and to must be valid dates with to after from.");
  if ((i.to.getTime() - i.from.getTime()) / 86_400_000 > MAX_WINDOW_DAYS) throw new IngestError(422, `The window can be at most ${MAX_WINDOW_DAYS} days.`);
  return { dataset: i.dataset as Dataset, from: i.from, to: i.to, mode: i.mode, budget: clampBudget(i.requestBudget) };
}

const scopeOf = (r: { dataset: string; repositoryId: number | null; windowFrom: Date; windowTo: Date; mode: string; requestBudget: number }, fullName: string | null) =>
  ({ dataset: r.dataset, repositoryId: r.repositoryId, repository: fullName, from: r.windowFrom.toISOString(), to: r.windowTo.toISOString(), mode: r.mode, requestBudget: r.requestBudget });

/**
 * Start a run. Refuses unless the ingestion switch is on (checked here as well as in the route). Dry run: one cheap request at most, stores only
 * the run row. Execute: claims the single running slot, then works in the background (or awaited when deps.awaitCompletion).
 */
export async function startRun(input: StartInput, deps: Deps = {}): Promise<StartResult> {
  if (!(await deliveryEnabled("ingestion"))) throw new IngestError(404, "This feature is switched off.");
  const v = validateStart(input);
  const repo = await prisma.scmRepository.findUnique({ where: { id: input.repositoryId }, select: { id: true, fullName: true, provider: true } });
  if (!repo) throw new IngestError(404, "Repository not found.");
  const adapter = resolveAdapter(v.dataset, repo.provider);
  const now = (deps.now ?? (() => new Date()))();
  const base = { dataset: v.dataset, repositoryId: repo.id, windowFrom: v.from, windowTo: v.to, mode: v.mode, requestBudget: v.budget };

  // Contract-only adapter: record the fact, fetch nothing.
  if (!adapter.live) {
    const probe = await adapter.plan(undefined, repo, { from: v.from, to: v.to });
    const reason = isUnavailable(probe) ? probe.reason : "Unavailable.";
    const counters = { ...emptyCounters(), unavailable: reason };
    if (v.mode === "dry_run") {
      const row = await prisma.deliverySyncRun.create({ data: { ...base, status: "dry_run_done", counters: asJson(counters), createdByUserId: input.userId, finishedAt: now } });
      await audit(input.userId, "delivery.ingest.dry_run", row.id, { ...scopeOf(row, repo.fullName), unavailable: true });
      return { id: row.id, status: row.status, counters, unavailable: reason };
    }
    const row = await prisma.deliverySyncRun.create({ data: { ...base, status: "failed", counters: asJson(counters), lastError: `Unavailable: ${reason}`.slice(0, 500), checkpoint: asJson({ pauseReason: "unavailable" }), createdByUserId: input.userId, finishedAt: now } });
    await upsertCoverage(repo.id, v.dataset, { status: "unavailable", coveredFrom: null, coveredTo: null, lastAttemptAt: now, itemCount: 0, note: reason });
    await audit(input.userId, "delivery.ingest.started", row.id, scopeOf(row, repo.fullName));
    await audit(input.userId, "delivery.ingest.finished", row.id, { ...scopeOf(row, repo.fullName), status: "unavailable", reason });
    return { id: row.id, status: row.status, counters, unavailable: reason };
  }

  const creds = deps.creds !== undefined ? deps.creds : await getGithubCreds();
  if (!creds) throw new IngestError(422, "GitHub is not configured.");
  const window: Window = { from: v.from, to: v.to };

  if (v.mode === "dry_run") {
    const client = new GithubClient({ creds, fetch: deps.fetch, sleep: deps.sleep, now: () => now.getTime(), random: deps.random, maxWaitMs: deps.maxWaitMs, requestLimit: 1 });
    let plan: Plan | null = null;
    let err: string | null = null;
    try {
      const p = await adapter.plan(client, repo, window);
      if (!isUnavailable(p)) plan = p;
    } catch (e) {
      err = describe(e, creds);
    }
    const counters: Counters = { ...emptyCounters(), requests: client.requests, ...(plan ? { plan } : {}) };
    const row = await prisma.deliverySyncRun.create({ data: { ...base, status: "dry_run_done", counters: asJson(counters), lastError: err, createdByUserId: input.userId, finishedAt: now } });
    await audit(input.userId, "delivery.ingest.dry_run", row.id, scopeOf(row, repo.fullName));
    return { id: row.id, status: row.status, counters };
  }

  const owner = randomUUID();
  let row;
  try {
    row = await prisma.deliverySyncRun.create({ data: { ...base, status: "running", checkpoint: asJson({ owner, phase: "walk", cursor: null, oldestAt: null }), counters: asJson(emptyCounters()), createdByUserId: input.userId, startedAt: now, heartbeatAt: now } });
  } catch (e) {
    if (isUnique(e)) throw new IngestError(409, ALREADY);
    throw e;
  }
  await audit(input.userId, "delivery.ingest.started", row.id, scopeOf(row, repo.fullName));
  const done = work(row.id, owner, { ...deps, creds }).catch((e) => console.error("[delivery-ingest] run crashed:", (e as Error).message));
  if (deps.awaitCompletion) await done;
  return { id: row.id, status: deps.awaitCompletion ? ((await prisma.deliverySyncRun.findUnique({ where: { id: row.id }, select: { status: true } }))?.status ?? "running") : "running", counters: emptyCounters() };
}

/** Pause or stop a running run; it takes effect before the next item. A run whose worker died (stale heartbeat) is moved there directly. */
export async function requestStop(userId: number | null, id: number, kind: "pause" | "stop"): Promise<boolean> {
  const stale = new Date(Date.now() - HEARTBEAT_STALE_MS);
  const target = kind === "pause" ? "paused" : "failed";
  const reason = kind === "pause" ? "requested" : "stopped";
  const err = kind === "stop" ? "Stopped by an administrator." : null;
  const direct = await prisma.$executeRaw`update delivery_sync_runs set status = ${target}, last_error = ${err}, finished_at = now(), checkpoint = coalesce(checkpoint,'{}'::jsonb) || ${JSON.stringify({ pauseReason: reason, stopRequested: null })}::jsonb
    where id = ${id} and mode = 'execute' and status = 'running' and heartbeat_at < ${stale}`;
  const flagged = direct > 0 ? 0 : await prisma.$executeRaw`update delivery_sync_runs set checkpoint = coalesce(checkpoint,'{}'::jsonb) || ${JSON.stringify({ stopRequested: kind })}::jsonb where id = ${id} and mode = 'execute' and status = 'running'`;
  if (direct + flagged > 0) await audit(userId, `delivery.ingest.${kind}`, id, { runId: id });
  return direct + flagged > 0;
}

/** Resume a paused run, or a running one whose process died (no heartbeat for HEARTBEAT_STALE_MS). Stopped/failed/completed runs cannot resume. */
export async function resumeRun(userId: number | null, id: number, opts: { requestBudget?: number } = {}, deps: Deps = {}): Promise<{ ok: boolean; message?: string }> {
  if (!(await deliveryEnabled("ingestion"))) throw new IngestError(404, "This feature is switched off.");
  const run = await prisma.deliverySyncRun.findUnique({ where: { id }, select: { dataset: true, repositoryId: true, repository: { select: { provider: true } } } });
  if (!run) return { ok: false, message: "Run not found." };
  if (run.repository && !resolveAdapter(run.dataset as Dataset, run.repository.provider).live) return { ok: false, message: "That dataset has no live adapter; there is nothing to resume." };
  const creds = deps.creds !== undefined ? deps.creds : await getGithubCreds();
  if (!creds) return { ok: false, message: "GitHub is not configured." };
  const owner = randomUUID();
  const budget = opts.requestBudget ? clampBudget(opts.requestBudget) : null;
  const stale = new Date(Date.now() - HEARTBEAT_STALE_MS);
  let n: number;
  try {
    n = await prisma.$executeRaw`update delivery_sync_runs set status = 'running', last_error = null, finished_at = null, heartbeat_at = now(),
      request_budget = coalesce(${budget}::int, request_budget),
      checkpoint = coalesce(checkpoint,'{}'::jsonb) || ${JSON.stringify({ owner, stopRequested: null, pauseReason: null, retryAfter: null })}::jsonb
      where id = ${id} and mode = 'execute' and (status = 'paused' or (status = 'running' and heartbeat_at < ${stale}))`;
  } catch (e) {
    if (isUnique(e)) return { ok: false, message: ALREADY };
    throw e;
  }
  if (n === 0) return { ok: false, message: "Only a paused run, or a running one that stopped responding, can be resumed." };
  await audit(userId, "delivery.ingest.resumed", id, { runId: id });
  const done = work(id, owner, { ...deps, creds }).catch((e) => console.error("[delivery-ingest] run crashed:", (e as Error).message));
  if (deps.awaitCompletion) await done;
  return { ok: true };
}

function describe(e: unknown, creds: GithubCreds | null): string {
  let m = e instanceof Error ? e.message : String(e);
  if (creds?.token) m = m.split(creds.token).join("[redacted]");
  return m.slice(0, 300);
}

type Halt = { reason: "requested" | "stopped" | "request_budget" | "rate_limited" | "fatal"; message?: string; retryAfterMs?: number };
class LostOwnership extends Error {}

/** The run loop. Exported for tests; production code reaches it through startRun / resumeRun. */
export async function work(id: number, owner: string, deps: Deps & { creds: GithubCreds }): Promise<void> {
  const row = await prisma.deliverySyncRun.findUnique({ where: { id }, include: { repository: { select: { id: true, fullName: true, provider: true } } } });
  const cp0 = (row?.checkpoint ?? {}) as Checkpoint;
  if (!row || row.status !== "running" || cp0.owner !== owner) return;
  const now = deps.now ?? (() => new Date());
  const repo = row.repository;
  const c: Counters = { ...emptyCounters(), ...(row.counters as Partial<Counters>) };
  const finish = async (status: "completed" | "paused" | "failed", o: { reason?: string; error?: string | null; coverage: CoveragePatchInput }) => {
    c.requests = baseRequests + client.requests;
    const cp: Checkpoint = { pauseReason: o.reason ?? null, stopRequested: null, retryAfter: null, ...(o.coverage.retryAfter ? { retryAfter: o.coverage.retryAfter } : {}), cursor: state.cursor, phase: state.phase, oldestAt: state.oldestAt };
    const n = await prisma.$executeRaw`update delivery_sync_runs set status = ${status}, counters = ${JSON.stringify(c)}::jsonb, last_error = ${o.error?.slice(0, 500) ?? null},
      checkpoint = coalesce(checkpoint,'{}'::jsonb) || ${JSON.stringify(cp)}::jsonb, heartbeat_at = now(), finished_at = now() where id = ${id} and checkpoint->>'owner' = ${owner}`;
    if (n === 0) return; // ownership lost: the new owner reports
    if (repo) await writeCoverage(repo.id, row.dataset as Dataset, window, c, state, status, o, now());
    await audit(row.createdByUserId, "delivery.ingest.finished", id, { ...scopeOf(row, repo?.fullName ?? null), status, pauseReason: o.reason ?? null, items: c.items, itemErrors: c.itemErrors, truncated: c.truncated, requests: c.requests });
  };
  type CoveragePatchInput = { retryAfter?: string; stopped?: boolean };
  const window: Window = { from: row.windowFrom, to: row.windowTo };
  const state = { phase: (cp0.phase ?? "walk") as "walk" | "compare", cursor: cp0.cursor ?? null, oldestAt: cp0.oldestAt ?? null };
  const baseRequests = c.requests;
  const client = new GithubClient({ creds: deps.creds, fetch: deps.fetch, sleep: deps.sleep, now: () => now().getTime(), random: deps.random, maxWaitMs: deps.maxWaitMs, requestLimit: row.requestBudget });
  if (!repo) return void (await finish("failed", { error: "The repository no longer exists.", coverage: {} }));
  const adapter = resolveAdapter(row.dataset as Dataset, repo.provider);
  const note = (s: string) => { if (c.notes.length < MAX_NOTES) c.notes.push(s.slice(0, 200)); };

  /** Heartbeat + read the stop flag. Also the ownership check. */
  const beat = async (): Promise<"pause" | "stop" | null> => {
    const r = await prisma.$queryRaw<{ s: string | null }[]>`update delivery_sync_runs set heartbeat_at = now() where id = ${id} and checkpoint->>'owner' = ${owner} and status = 'running' returning checkpoint->>'stopRequested' s`;
    if (r.length === 0) throw new LostOwnership();
    return (r[0].s as "pause" | "stop" | null) ?? null;
  };
  const saveProgress = async () => {
    c.requests = baseRequests + client.requests;
    const cp: Checkpoint = { cursor: state.cursor, phase: state.phase, oldestAt: state.oldestAt };
    const n = await prisma.$executeRaw`update delivery_sync_runs set counters = ${JSON.stringify(c)}::jsonb, checkpoint = coalesce(checkpoint,'{}'::jsonb) || ${JSON.stringify(cp)}::jsonb, heartbeat_at = now() where id = ${id} and checkpoint->>'owner' = ${owner}`;
    if (n === 0) throw new LostOwnership();
  };

  /** Run units with bounded concurrency. The stop flag, budget and heartbeat are consulted before each unit; the first halt wins. */
  const runUnits = async <U>(units: U[], handler: (u: U) => Promise<void>, onItemError: (u: U, e: unknown) => void): Promise<Halt | null> => {
    let next = 0;
    let halt: Halt | null = null;
    const worker = async () => {
      while (!halt) {
        const i = next++;
        if (i >= units.length) return;
        const flag = await beat();
        if (flag) { halt ??= { reason: flag === "stop" ? "stopped" : "requested" }; return; }
        try {
          await handler(units[i]);
        } catch (e) {
          if (e instanceof LostOwnership) throw e;
          const h = haltOf(e, deps.creds);
          if (h) { halt ??= h; return; }
          onItemError(units[i], e);
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    return halt;
  };

  const handlePr = async (pr: Parameters<typeof storePullRequest>[1]) => {
    const r = await storePullRequest(repo.id, pr, { runId: id, now: now() });
    c.items++; if (r.created) c.itemsNew++;
    c.eventsNew += r.eventsNew; c.commitsNew += r.commitsNew; c.linksNew += r.linksNew;
  };

  try {
    if (state.phase === "walk") {
      for (;;) {
        const flag = await beat();
        if (flag) return finishHalt({ reason: flag === "stop" ? "stopped" : "requested" });
        let page;
        try {
          page = await adapter.fetchPage(client, repo, window, state.cursor);
        } catch (e) {
          const h = haltOf(e, deps.creds);
          if (h) return finishHalt(h);
          if (e instanceof GithubHttpError && e.fatal) return finish("failed", { error: describe(e, deps.creds), coverage: {} });
          return finish("paused", { reason: "error", error: describe(e, deps.creds), coverage: {} }); // a failed page pauses with the error
        }
        if (isUnavailable(page)) return finishUnavailable(page.reason);
        c.pages++;
        for (const n of page.incomplete) { c.truncated++; note(n); }

        let halt: Halt | null;
        if (row.dataset === "commits") {
          const chunks: (typeof page.items)[] = [];
          for (let i = 0; i < page.items.length; i += COMMIT_CHUNK) chunks.push(page.items.slice(i, i + COMMIT_CHUNK));
          halt = await runUnits(chunks, async (ch) => { const r = await storeCommits(repo.id, ch as never, { runId: id, now: now() }); c.items += ch.length; c.itemsNew += r.created; }, (_u, e) => { c.itemErrors++; note(`commit batch: ${describe(e, deps.creds)}`); });
        } else if (row.dataset === "pull_requests") {
          halt = await runUnits(page.items, (pr) => handlePr(pr as never), (pr, e) => { c.itemErrors++; note(`PR #${(pr as { number: number }).number}: ${describe(e, deps.creds)}`); });
        } else {
          halt = await runUnits(page.items, async (it) => {
            const ex = adapter.expand ? await adapter.expand(client, repo, it) : { items: [it], incomplete: [] as string[] };
            if (isUnavailable(ex)) throw new Error(ex.reason);
            for (const n of ex.incomplete) { c.truncated++; note(n); }
            for (const x of ex.items) {
              if (row.dataset === "pipelines") { const r = await storePipelineRun(repo.id, x, { runId: id, now: now() }); if (r.created) c.itemsNew++; c.jobsNew += r.jobsNew; }
              else { const r = await storeDeployment(repo.id, x, { runId: id, now: now() }); if (r.created) c.itemsNew++; c.statusesNew += r.statusesNew; }
              c.items++;
            }
          }, (it, e) => { c.itemErrors++; note(`${row.dataset} ${(it as { externalId?: string }).externalId ?? "?"}: ${describe(e, deps.creds)}`); });
        }
        if (halt) return finishHalt(halt); // page not checkpointed: a resume re-reads it
        if (page.oldestAt && (!state.oldestAt || page.oldestAt.toISOString() < state.oldestAt)) state.oldestAt = page.oldestAt.toISOString();
        state.cursor = page.nextCursor;
        await saveProgress();
        if (!page.nextCursor) break;
      }
      if (row.dataset === "deployments") state.phase = "compare";
    }

    if (state.phase === "compare") {
      // Deployed-commit association: only between two consecutive SUCCESSFUL deployments of one repo+environment, both stored.
      const pairs = await successPairs(repo.id, window);
      const halt = await runUnits(pairs, async (p) => {
        const r = await adapter.compare!(client, repo, p.base.sha, p.head.sha);
        if (isUnavailable(r)) throw new Error(r.reason);
        const s = await storeCompareRange(repo.id, p.head.id, r.commits, { runId: id, now: now() });
        c.compareRanges += s.linked > 0 ? 1 : 0;
        if (r.truncated) { c.compareTruncated++; note(`compare ${p.base.sha.slice(0, 7)}...${p.head.sha.slice(0, 7)} truncated at the commit cap`); }
      }, (p, e) => { c.compareErrors++; note(`compare for deployment ${p.head.id}: ${describe(e, deps.creds)}`); });
      if (halt) return finishHalt(halt);
    }
    state.cursor = null;
    await finish("completed", { coverage: {} });
  } catch (e) {
    if (e instanceof LostOwnership) return;
    const h = haltOf(e, deps.creds);
    if (h) return finishHalt(h);
    await finish("failed", { error: describe(e, deps.creds), coverage: {} }).catch(() => undefined);
  }

  async function finishHalt(h: Halt) {
    if (h.reason === "stopped") return finish("failed", { reason: "stopped", error: "Stopped by an administrator.", coverage: { stopped: true } });
    if (h.reason === "fatal") return finish("failed", { error: h.message, coverage: {} });
    const retry = h.retryAfterMs !== undefined ? new Date(now().getTime() + h.retryAfterMs).toISOString() : undefined;
    return finish("paused", { reason: h.reason, error: h.reason === "rate_limited" ? `Rate limited by GitHub; retry after ${retry ?? "a while"}.` : null, coverage: retry ? { retryAfter: retry } : {} });
  }
  async function finishUnavailable(reason: string) {
    c.unavailable = reason;
    await finish("failed", { error: `Unavailable: ${reason}`, coverage: {} });
  }
}

/** Classify an error that must halt the run (not be counted as one failed item). */
function haltOf(e: unknown, creds: GithubCreds | null): Halt | null {
  if (e instanceof BudgetExhausted) return { reason: "request_budget" };
  if (e instanceof RateLimitPause) return { reason: "rate_limited", retryAfterMs: e.waitMs };
  if (e instanceof GithubHttpError && (e.status === 401 || e.status === 403)) return { reason: "fatal", message: describe(e, creds) };
  return null;
}

async function writeCoverage(repositoryId: number, dataset: Dataset, window: Window, c: Counters, st: { phase: string; oldestAt: string | null }, status: "completed" | "paused" | "failed", o: { reason?: string; error?: string | null; coverage: { stopped?: boolean } }, now: Date) {
  const base = { lastAttemptAt: now, itemCount: c.items };
  const issues = [c.itemErrors ? `${c.itemErrors} item(s) failed` : "", c.truncated ? `${c.truncated} truncation(s)` : "", c.compareErrors ? `${c.compareErrors} compare failure(s)` : "", c.compareTruncated ? `${c.compareTruncated} compare range(s) capped` : ""].filter(Boolean).join("; ");
  const notes = c.notes.slice(0, 2).join(" | ");
  const text = (s: string) => [s, issues, notes].filter(Boolean).join(". ");
  let patch: CoveragePatch;
  if (status === "completed") {
    const clean = c.itemErrors === 0 && c.truncated === 0;
    patch = { ...base, status: clean ? "complete" : "partial", coveredFrom: window.from, coveredTo: window.to, ...(clean ? { lastSuccessAt: now } : {}), note: clean ? (issues ? text("Complete; some compare-range data is missing") : null) : text("Window fetched with gaps") };
  } else if (status === "failed" && !o.coverage.stopped) {
    patch = { ...base, status: "failed", note: text(`Failed: ${o.error ?? "error"}`) };
  } else {
    // paused or stopped: the part reached. Deployment association pauses still cover the whole window of deployments.
    const reached = st.phase === "compare" ? window.from : st.oldestAt ? new Date(Math.max(Date.parse(st.oldestAt), window.from.getTime())) : null;
    const prev = await getCoverage(repositoryId, dataset);
    const spans = prev?.status === "complete" && prev.coveredFrom && prev.coveredTo && prev.coveredFrom <= window.from && prev.coveredTo >= window.to;
    patch = spans
      ? { lastAttemptAt: now, status: "complete", note: `A later run paused (${o.reason ?? "stopped"}); earlier complete coverage kept.` }
      : { ...base, status: "partial", coveredFrom: reached, coveredTo: reached ? window.to : null, note: text(`Run ${o.coverage.stopped ? "stopped" : `paused (${o.reason ?? "?"})`} before the window was fully fetched`) };
  }
  await upsertCoverage(repositoryId, dataset, patch);
}

// ---------------------------------------------------------------------------------------------------------------- listing

export type RunView = {
  id: number; dataset: string; repositoryId: number | null; repository: string | null; mode: string; status: string; pauseReason: string | null; retryAfter: string | null;
  windowFrom: string; windowTo: string; requestBudget: number; counters: Counters; lastError: string | null; startedAt: string; heartbeatAt: string; finishedAt: string | null;
};

/** Most recent runs (at most 50), newest first. `where` carries the caller's repository visibility. */
export async function listRuns(where: Record<string, unknown> = {}, limit = 50): Promise<RunView[]> {
  const rows = await prisma.deliverySyncRun.findMany({ where, orderBy: { id: "desc" }, take: Math.min(Math.max(limit, 1), 50), include: { repository: { select: { fullName: true } } } });
  return rows.map((r) => {
    const cp = (r.checkpoint ?? {}) as Checkpoint;
    return {
      id: r.id, dataset: r.dataset, repositoryId: r.repositoryId, repository: r.repository?.fullName ?? null, mode: r.mode, status: r.status, pauseReason: cp.pauseReason ?? null, retryAfter: cp.retryAfter ?? null,
      windowFrom: r.windowFrom.toISOString(), windowTo: r.windowTo.toISOString(), requestBudget: r.requestBudget, counters: { ...emptyCounters(), ...(r.counters as Partial<Counters>) },
      lastError: r.lastError, startedAt: r.startedAt.toISOString(), heartbeatAt: r.heartbeatAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null,
    };
  });
}
