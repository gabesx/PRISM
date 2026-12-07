import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getPerfConfig, type PerfConfig } from "@/lib/performance/config";
import { readReport } from "@/lib/performance/testReportSections";
import { qualityEnabled } from "../access";
import { loadMappings, mappingGaps, type QualityMappings } from "../mappings";
import { getSetting } from "@/lib/settings";
import { EXEC_DONE_KEY, EXEC_NEGATIVE_KEY, readExecutionSemantics } from "./semantics";
import { deriveRef, mapProgressPoints, type ExecutionRule } from "./derive";
import { NO_TEST_RESULTS_REASON } from "./contracts";
import {
  countIssuesByProject, countRefsByProject, defectHistory, dryRunSink, getCoverage, loadFacts, loadLinkBatch, loadReportBatch, loadVersionBatch, realSink, upsertCoverage,
  type CoveragePatch, type Sink,
} from "./store";

// Manual, bounded evidence materialisation (modelled on src/lib/delivery/ingest/runs.ts and src/lib/performance/historyBackfill.ts). NOTHING here is
// scheduled: no cron, no timer, no startup hook, and no external call. A run exists only because an authorised person called startRun.
//
// DATASETS
//   evidence_refs        phase `links`: Jira links of a mapped test link type -> quality_evidence_refs. phase `versions`: current fix-version rows of
//                        mapped defects and test executions -> quality_release_links (evidence fix_version). Rows examined = links + version rows.
//   execution_snapshots  phase `reports`: Test Completion Report progress points -> quality_execution_snapshots (append-only). Rows examined = reports.
//
// LIFECYCLE (quality_sync_runs.status): running -> completed | paused | failed. dry_run_done = a dry run.
//  * The table has no owner/stop columns, so they live in the checkpoint JSON (merged with `||`): { owner, phase, cursor, stopRequested, pauseReason }.
//  * `stop` is final and stored as failed ("Stopped by an administrator.", pauseReason stopped); `pause` is resumable.
//  * One running run per dataset: the partial unique index quality_sync_runs_one_running; a violation becomes a friendly 409.
//  * Ownership: every (re)start stamps a fresh owner token; the worker's heartbeat, checkpoint and finish writes are conditional on it, and it is
//    re-verified before every batch. A worker that lost the run exits without writing further batches. A resume is ONE conditional UPDATE (paused,
//    or running with a heartbeat older than HEARTBEAT_STALE_MS), so two concurrent resumes cannot both win.
//  * Budget: rowBudget bounds the rows examined in one stretch of work (a resume gets a fresh allowance; counters keep lifetime totals). Exhausting it
//    PAUSES the run (pauseReason row_budget) with the cursor of the last finished batch.
//  * Isolation: one bad row increments itemErrors and the run continues.
//  * Dry run: the same derivation, bounded by the same budget, counts what WOULD be written and writes only the run row (and its audit row).
//
// COVERAGE (quality_source_coverage; complete = the whole dataset was processed without failure or truncation; partial; failed; unavailable; no row =
// Unknown). Written when a run ends. A paused run never downgrades an existing complete row. test_results is always `unavailable`.

export const DEFAULT_ROW_BUDGET = 20_000;
export const MAX_ROW_BUDGET = 200_000;
export const HEARTBEAT_STALE_MS = 120_000;
export const BATCH_SIZE = 200;
const MAX_NOTES = 20;
export const INGEST_DATASETS = ["evidence_refs", "execution_snapshots"] as const;
export type IngestDataset = (typeof INGEST_DATASETS)[number];

export class IngestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export type Counters = {
  examined: number;
  refsNew: number; refsSeen: number; skippedBothTest: number; skippedNotTest: number; skippedMissingIssue: number;
  releaseLinksNew: number; releaseLinksSeen: number;
  reports: number; reportsWithPoints: number; points: number; snapshotsNew: number; snapshotsSeen: number; badPoints: number; inconsistentPoints: number;
  itemErrors: number; notes: string[];
  unavailable?: string;
};
export const emptyCounters = (): Counters => ({ examined: 0, refsNew: 0, refsSeen: 0, skippedBothTest: 0, skippedNotTest: 0, skippedMissingIssue: 0, releaseLinksNew: 0, releaseLinksSeen: 0, reports: 0, reportsWithPoints: 0, points: 0, snapshotsNew: 0, snapshotsSeen: 0, badPoints: 0, inconsistentPoints: 0, itemErrors: 0, notes: [] });

type Phase = "links" | "versions" | "reports";
type Checkpoint = { owner?: string; phase?: Phase; cursor?: string | null; stopRequested?: "pause" | "stop" | null; pauseReason?: string | null };

export type Deps = { now?: () => Date; batchSize?: number; /** Tests: resolve startRun/resumeRun only after the run settled. */ awaitCompletion?: boolean; /** Tests: called before each batch is processed. */ beforeBatch?: (phase: Phase, cursor: string | null) => Promise<void> | void };
export type StartInput = { dataset: string; mode: string; rowBudget?: number; userId: number | null };
export type StartResult = { id: number; status: string; counters: Counters; unavailable?: string };

const isUnique = (e: unknown) => (e as { code?: string })?.code === "P2002" || /23505|duplicate key|unique/i.test(String((e as Error)?.message ?? e));
const clampBudget = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.min(Math.floor(v), MAX_ROW_BUDGET) : DEFAULT_ROW_BUDGET);
const ALREADY = "An ingestion run is already running for this dataset. Pause or stop it first.";
const OFF = "This feature is switched off.";
const asJson = (v: unknown) => v as Prisma.InputJsonValue;

/** Audit rows describe the scope of the run only: no secrets exist in this flow. A failed audit write never fails a run. */
const audit = (userId: number | null, action: string, runId: number, details: Record<string, unknown>) =>
  prisma.auditLog.create({ data: { userId, action, category: "quality", resourceType: "quality_sync_run", resourceId: String(runId), details: JSON.stringify(details) } }).then(() => undefined, () => undefined);

export function validateStart(i: StartInput): { dataset: IngestDataset; mode: "execute" | "dry_run"; budget: number } {
  if (!(INGEST_DATASETS as readonly string[]).includes(i.dataset)) throw new IngestError(422, `dataset must be one of ${INGEST_DATASETS.join(", ")}.`);
  if (i.mode !== "execute" && i.mode !== "dry_run") throw new IngestError(422, "mode must be execute or dry_run.");
  if (i.rowBudget !== undefined && (typeof i.rowBudget !== "number" || !Number.isInteger(i.rowBudget) || i.rowBudget < 1 || i.rowBudget > MAX_ROW_BUDGET)) throw new IngestError(422, `rowBudget must be an integer from 1 to ${MAX_ROW_BUDGET}.`);
  return { dataset: i.dataset as IngestDataset, mode: i.mode, budget: clampBudget(i.rowBudget) };
}

/** Phases a dataset can run with the current mappings, and the reason when there is nothing to do. */
export function plan(dataset: IngestDataset, m: QualityMappings): { phases: Phase[]; reason: string | null } {
  if (dataset === "execution_snapshots") return { phases: ["reports"], reason: null };
  const g = mappingGaps(m);
  const phases: Phase[] = [];
  if (!g.tests) phases.push("links");
  if (m.defect_type.length > 0 || m.test_execution_type.length > 0) phases.push("versions");
  const reasons = [g.tests, g.defects].filter((x): x is string => !!x);
  return { phases, reason: phases.length ? null : reasons.join(" ") };
}

const scopeOf = (r: { dataset: string; mode: string; rowBudget: number }) => ({ dataset: r.dataset, mode: r.mode, rowBudget: r.rowBudget });

// ---------------------------------------------------------------------------------------------------------------- phase handlers

type PhaseCtx = { m: QualityMappings; cfg: PerfConfig; sink: Sink; runId: number | null; now: Date; c: Counters; note: (s: string) => void; exec: { rule: ExecutionRule; negatives: string[] } };

/** The Test Execution semantics settings, read once per run. Anything unreadable falls back to the strict default (Done with no resolution is Unknown). */
export async function loadExecutionSemantics(): Promise<{ rule: ExecutionRule; negatives: string[] }> {
  const [on, neg] = await Promise.all([getSetting<unknown>(EXEC_DONE_KEY).catch(() => false), getSetting<unknown>(EXEC_NEGATIVE_KEY).catch(() => null)]);
  const s = readExecutionSemantics(on, neg);
  return { rule: { doneCountsAsExecuted: s.doneCountsAsExecuted }, negatives: s.negatives };
}
type Batch = { n: number; cursor: string | null };

async function stepLinks(x: PhaseCtx, cursor: string | null, limit: number): Promise<Batch> {
  const rows = await loadLinkBatch(x.m, Number(cursor ?? 0), limit);
  if (rows.length === 0) return { n: 0, cursor };
  const facts = await loadFacts([...new Set(rows.flatMap((r) => [r.fromKey, r.toKey]))], x.m, x.cfg, x.exec.negatives);
  for (const r of rows) {
    x.c.examined++;
    try {
      const d = deriveRef(r, facts.get(r.fromKey), facts.get(r.toKey), x.m, x.exec.rule);
      if (!d.ok) {
        if (d.skip === "both_test") x.c.skippedBothTest++;
        else if (d.skip === "missing_issue") x.c.skippedMissingIssue++;
        else x.c.skippedNotTest++;
        continue;
      }
      if ((await x.sink.ref(d, { runId: x.runId, now: x.now })) === "created") x.c.refsNew++; else x.c.refsSeen++;
    } catch (e) {
      x.c.itemErrors++;
      x.note(`link ${r.id}: ${errText(e)}`);
    }
  }
  return { n: rows.length, cursor: String(rows[rows.length - 1].id) };
}

async function stepVersions(x: PhaseCtx, cursor: string | null, limit: number): Promise<Batch> {
  const rows = await loadVersionBatch(x.m, cursor, limit);
  for (const r of rows) {
    x.c.examined++;
    try {
      if ((await x.sink.releaseLink(r.versionId, r.kind, r.issueKey, { runId: x.runId, now: x.now })) === "created") x.c.releaseLinksNew++; else x.c.releaseLinksSeen++;
    } catch (e) {
      x.c.itemErrors++;
      x.note(`version row ${r.cursor}: ${errText(e)}`);
    }
  }
  return { n: rows.length, cursor: rows.length ? rows[rows.length - 1].cursor : cursor };
}

async function stepReports(x: PhaseCtx, cursor: string | null, limit: number): Promise<Batch> {
  const rows = await loadReportBatch(Number(cursor ?? 0), limit);
  for (const r of rows) {
    x.c.examined++; x.c.reports++;
    try {
      const points = readReport(r.report).progress.points;
      if (points.length) x.c.reportsWithPoints++;
      x.c.points += points.length;
      const mapped = mapProgressPoints(r.id, points);
      x.c.badPoints += mapped.badPoints;
      x.c.inconsistentPoints += mapped.inconsistentPoints;
      for (const s of mapped.rows) {
        try {
          if ((await x.sink.snapshot(s)) === "created") x.c.snapshotsNew++; else x.c.snapshotsSeen++;
        } catch (e) {
          x.c.itemErrors++;
          x.note(`report ${r.id} ${s.takenAt}: ${errText(e)}`);
        }
      }
    } catch (e) {
      x.c.itemErrors++;
      x.note(`report ${r.id}: ${errText(e)}`);
    }
  }
  return { n: rows.length, cursor: rows.length ? String(rows[rows.length - 1].id) : cursor };
}
const STEP: Record<Phase, (x: PhaseCtx, cursor: string | null, limit: number) => Promise<Batch>> = { links: stepLinks, versions: stepVersions, reports: stepReports };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 150);

// ---------------------------------------------------------------------------------------------------------------- start / stop / resume

/**
 * Start a run. Refuses unless the ingestion switch is on (checked here as well as in the route). Dry run: counts what would be written, writes only
 * the run row. Execute: claims the single running slot, then works in the background (or awaited when deps.awaitCompletion).
 */
export async function startRun(input: StartInput, deps: Deps = {}): Promise<StartResult> {
  if (!(await qualityEnabled("ingestion"))) throw new IngestError(404, OFF);
  const v = validateStart(input);
  const now = (deps.now ?? (() => new Date()))();
  const base = { dataset: v.dataset, mode: v.mode, rowBudget: v.budget };
  const m = await loadMappings();
  const p = plan(v.dataset, m);

  // Nothing can be recognised without mappings: record the fact and the reason, write no evidence.
  if (p.reason !== null) {
    const counters = { ...emptyCounters(), unavailable: p.reason };
    if (v.mode === "dry_run") {
      const row = await prisma.qualitySyncRun.create({ data: { ...base, status: "dry_run_done", counters: asJson(counters), createdByUserId: input.userId, finishedAt: now } });
      await audit(input.userId, "quality.ingest.dry_run", row.id, { ...scopeOf(row), unavailable: true });
      return { id: row.id, status: row.status, counters, unavailable: p.reason };
    }
    const row = await prisma.qualitySyncRun.create({ data: { ...base, status: "failed", counters: asJson(counters), lastError: `Unavailable: ${p.reason}`.slice(0, 500), checkpoint: asJson({ pauseReason: "unavailable" }), createdByUserId: input.userId, finishedAt: now } });
    await writeCoverage(v.dataset, m, { counters, status: "failed", unavailableRun: true, stopped: false, now });
    await audit(input.userId, "quality.ingest.started", row.id, scopeOf(row));
    await audit(input.userId, "quality.ingest.finished", row.id, { ...scopeOf(row), status: "unavailable", reason: p.reason });
    return { id: row.id, status: row.status, counters, unavailable: p.reason };
  }

  if (v.mode === "dry_run") {
    // Counting never takes the running slot and writes nothing but the run row.
    const c = emptyCounters();
    let err: string | null = null;
    try {
      await countOnly(v.dataset, p.phases, m, v.budget, c, deps, now);
    } catch (e) {
      err = errText(e);
    }
    const row = await prisma.qualitySyncRun.create({ data: { ...base, status: "dry_run_done", counters: asJson(c), lastError: err, createdByUserId: input.userId, finishedAt: now } });
    await audit(input.userId, "quality.ingest.dry_run", row.id, { ...scopeOf(row), examined: c.examined, refsNew: c.refsNew, releaseLinksNew: c.releaseLinksNew, snapshotsNew: c.snapshotsNew, ...(err ? { error: true } : {}) });
    return { id: row.id, status: row.status, counters: c };
  }

  const owner = randomUUID();
  let row;
  try {
    row = await prisma.qualitySyncRun.create({ data: { ...base, status: "running", checkpoint: asJson({ owner, phase: p.phases[0], cursor: null }), counters: asJson(emptyCounters()), createdByUserId: input.userId, startedAt: now, heartbeatAt: now } });
  } catch (e) {
    if (isUnique(e)) throw new IngestError(409, ALREADY);
    throw e;
  }
  await audit(input.userId, "quality.ingest.started", row.id, scopeOf(row));
  const done = work(row.id, owner, deps).catch((e) => console.error("[quality-ingest] run crashed:", (e as Error).message));
  if (deps.awaitCompletion) await done;
  return { id: row.id, status: deps.awaitCompletion ? ((await prisma.qualitySyncRun.findUnique({ where: { id: row.id }, select: { status: true } }))?.status ?? "running") : "running", counters: emptyCounters() };
}

async function countOnly(dataset: IngestDataset, phases: Phase[], m: QualityMappings, budget: number, c: Counters, deps: Deps, now: Date) {
  const cfg = await getPerfConfig();
  const x: PhaseCtx = { m, cfg, sink: dryRunSink, runId: null, now, c, exec: await loadExecutionSemantics(), note: (s) => { if (c.notes.length < MAX_NOTES) c.notes.push(s.slice(0, 200)); } };
  const size = deps.batchSize ?? BATCH_SIZE;
  let used = 0;
  for (const ph of phases) {
    let cursor: string | null = null;
    for (;;) {
      const left = budget - used;
      if (left <= 0) {
        if (await peekMore(ph, x, cursor)) c.notes.push(`Dry run stopped at the row budget (${budget}); the figures cover only the rows examined.`);
        break;
      }
      const b = await STEP[ph](x, cursor, Math.min(size, left));
      if (b.n === 0) break;
      used += b.n; cursor = b.cursor;
    }
  }
}

/** Pause or stop a running run; it takes effect before the next batch. A run whose worker died (stale heartbeat) is moved there directly. */
export async function requestStop(userId: number | null, id: number, kind: "pause" | "stop"): Promise<boolean> {
  const stale = new Date(Date.now() - HEARTBEAT_STALE_MS);
  const target = kind === "pause" ? "paused" : "failed";
  const reason = kind === "pause" ? "requested" : "stopped";
  const err = kind === "stop" ? "Stopped by an administrator." : null;
  const direct = await prisma.$executeRaw`update quality_sync_runs set status = ${target}, last_error = ${err}, finished_at = now(), checkpoint = coalesce(checkpoint,'{}'::jsonb) || ${JSON.stringify({ pauseReason: reason, stopRequested: null })}::jsonb
    where id = ${id} and mode = 'execute' and status = 'running' and heartbeat_at < ${stale}`;
  // A paused run can be stopped for good (it then cannot be resumed).
  const fromPaused = direct === 0 && kind === "stop" ? await prisma.$executeRaw`update quality_sync_runs set status = 'failed', last_error = 'Stopped by an administrator.', finished_at = now(), checkpoint = coalesce(checkpoint,'{}'::jsonb) || ${JSON.stringify({ pauseReason: "stopped", stopRequested: null })}::jsonb where id = ${id} and mode = 'execute' and status = 'paused'` : 0;
  const flagged = direct + fromPaused > 0 ? 0 : await prisma.$executeRaw`update quality_sync_runs set checkpoint = coalesce(checkpoint,'{}'::jsonb) || ${JSON.stringify({ stopRequested: kind })}::jsonb where id = ${id} and mode = 'execute' and status = 'running'`;
  if (direct + fromPaused + flagged > 0) await audit(userId, `quality.ingest.${kind}`, id, { runId: id });
  return direct + fromPaused + flagged > 0;
}

/** Resume a paused run, or a running one whose process died. Stopped/failed/completed runs cannot resume. */
export async function resumeRun(userId: number | null, id: number, opts: { rowBudget?: number } = {}, deps: Deps = {}): Promise<{ ok: boolean; message?: string }> {
  if (!(await qualityEnabled("ingestion"))) throw new IngestError(404, OFF);
  const run = await prisma.qualitySyncRun.findUnique({ where: { id }, select: { id: true } });
  if (!run) return { ok: false, message: "Run not found." };
  const owner = randomUUID();
  const budget = opts.rowBudget ? clampBudget(opts.rowBudget) : null;
  const stale = new Date(Date.now() - HEARTBEAT_STALE_MS);
  let n: number;
  try {
    n = await prisma.$executeRaw`update quality_sync_runs set status = 'running', last_error = null, finished_at = null, heartbeat_at = now(),
      row_budget = coalesce(${budget}::int, row_budget),
      checkpoint = coalesce(checkpoint,'{}'::jsonb) || ${JSON.stringify({ owner, stopRequested: null, pauseReason: null })}::jsonb
      where id = ${id} and mode = 'execute' and (status = 'paused' or (status = 'running' and heartbeat_at < ${stale}))`;
  } catch (e) {
    if (isUnique(e)) return { ok: false, message: ALREADY };
    throw e;
  }
  if (n === 0) return { ok: false, message: "Only a paused run, or a running one that stopped responding, can be resumed." };
  await audit(userId, "quality.ingest.resumed", id, { runId: id });
  const done = work(id, owner, deps).catch((e) => console.error("[quality-ingest] run crashed:", (e as Error).message));
  if (deps.awaitCompletion) await done;
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------------------------- the run loop

class LostOwnership extends Error {}
type Halt = { reason: "requested" | "stopped" | "row_budget" };

/** The run loop. Exported for tests; production code reaches it through startRun / resumeRun. */
export async function work(id: number, owner: string, deps: Deps = {}): Promise<void> {
  const row = await prisma.qualitySyncRun.findUnique({ where: { id } });
  const cp0 = (row?.checkpoint ?? {}) as Checkpoint;
  if (!row || row.status !== "running" || cp0.owner !== owner) return; // not ours (or not running): write nothing
  const now = deps.now ?? (() => new Date());
  const dataset = row.dataset as IngestDataset;
  const m = await loadMappings();
  const p = plan(dataset, m);
  const c: Counters = { ...emptyCounters(), ...(row.counters as Partial<Counters>) };
  const state = { phase: (cp0.phase ?? p.phases[0]) as Phase, cursor: cp0.cursor ?? null };
  const note = (s: string) => { if (c.notes.length < MAX_NOTES) c.notes.push(s.slice(0, 200)); };

  const finish = async (status: "completed" | "paused" | "failed", o: { reason?: string; error?: string | null; stopped?: boolean }) => {
    const cp: Checkpoint = { pauseReason: o.reason ?? null, stopRequested: null, cursor: state.cursor, phase: state.phase };
    const n = await prisma.$executeRaw`update quality_sync_runs set status = ${status}, counters = ${JSON.stringify(c)}::jsonb, last_error = ${o.error?.slice(0, 500) ?? null},
      checkpoint = coalesce(checkpoint,'{}'::jsonb) || ${JSON.stringify(cp)}::jsonb, heartbeat_at = now(), finished_at = now() where id = ${id} and checkpoint->>'owner' = ${owner}`;
    if (n === 0) return; // ownership lost: the new owner reports
    await writeCoverage(dataset, m, { counters: c, status, unavailableRun: false, stopped: !!o.stopped, now: now() });
    await audit(row.createdByUserId, "quality.ingest.finished", id, { ...scopeOf(row), status, pauseReason: o.reason ?? null, examined: c.examined, itemErrors: c.itemErrors });
  };
  const beat = async (): Promise<"pause" | "stop" | null> => {
    const r = await prisma.$queryRaw<{ s: string | null }[]>`update quality_sync_runs set heartbeat_at = now() where id = ${id} and checkpoint->>'owner' = ${owner} and status = 'running' returning checkpoint->>'stopRequested' s`;
    if (r.length === 0) throw new LostOwnership();
    return (r[0].s as "pause" | "stop" | null) ?? null;
  };
  const save = async () => {
    const n = await prisma.$executeRaw`update quality_sync_runs set counters = ${JSON.stringify(c)}::jsonb, checkpoint = coalesce(checkpoint,'{}'::jsonb) || ${JSON.stringify({ cursor: state.cursor, phase: state.phase })}::jsonb, heartbeat_at = now() where id = ${id} and checkpoint->>'owner' = ${owner}`;
    if (n === 0) throw new LostOwnership();
  };

  try {
    if (p.phases.length === 0) return await finish("failed", { error: `Unavailable: ${p.reason}` });
    const cfg = await getPerfConfig();
    const x: PhaseCtx = { m, cfg, sink: realSink, runId: id, now: now(), c, note, exec: await loadExecutionSemantics() };
    const size = deps.batchSize ?? BATCH_SIZE;
    let used = 0;
    const startAt = Math.max(p.phases.indexOf(state.phase), 0);
    let halt: Halt | null = null;
    for (const ph of p.phases.slice(startAt)) {
      if (ph !== state.phase) { state.phase = ph; state.cursor = null; }
      for (;;) {
        const flag = await beat();
        if (flag) { halt = { reason: flag === "stop" ? "stopped" : "requested" }; break; }
        const left = row.rowBudget - used;
        if (left <= 0) {
          // Budget used up: pause only if there is more to read, otherwise the phase is simply finished.
          const peek = await peekMore(ph, x, state.cursor);
          if (peek) halt = { reason: "row_budget" };
          break;
        }
        await deps.beforeBatch?.(ph, state.cursor);
        x.now = now();
        const b = await STEP[ph](x, state.cursor, Math.min(size, left));
        if (b.n === 0) break;
        used += b.n; state.cursor = b.cursor;
        await save();
      }
      if (halt) break;
    }
    if (halt) {
      if (halt.reason === "stopped") return await finish("failed", { reason: "stopped", error: "Stopped by an administrator.", stopped: true });
      return await finish("paused", { reason: halt.reason });
    }
    state.cursor = null;
    await finish("completed", {});
  } catch (e) {
    if (e instanceof LostOwnership) return;
    await finish("failed", { error: errText(e) }).catch(() => undefined);
  }
}

/** Is there at least one more row to read after the cursor? Uses a throwaway counter and the dry sink so nothing is written. */
async function peekMore(ph: Phase, x: PhaseCtx, cursor: string | null): Promise<boolean> {
  if (ph === "links") return (await loadLinkBatch(x.m, Number(cursor ?? 0), 1)).length > 0;
  if (ph === "versions") return (await loadVersionBatch(x.m, cursor, 1)).length > 0;
  return (await loadReportBatch(Number(cursor ?? 0), 1)).length > 0;
}

// ---------------------------------------------------------------------------------------------------------------- coverage

type CoverageIn = { counters: Counters; status: "completed" | "paused" | "failed"; unavailableRun: boolean; stopped: boolean; now: Date };

/** How a run ended, as a coverage status for the datasets it fed. A paused/stopped run never downgrades an existing complete row. */
async function resolve(scope: string, dataset: Parameters<typeof getCoverage>[1], r: CoverageIn, clean: boolean, itemCount: number, okNote: string | null, gapNote: string): Promise<CoveragePatch> {
  const base = { lastAttemptAt: r.now, itemCount };
  if (r.status === "completed") return clean ? { ...base, status: "complete", lastSuccessAt: r.now, note: okNote } : { ...base, status: "partial", note: gapNote };
  if (r.status === "failed" && !r.stopped) return { ...base, status: "failed", note: "The last run failed before the dataset was fully processed." };
  const prev = await getCoverage(scope, dataset);
  if (prev?.status === "complete") return { lastAttemptAt: r.now, status: "complete", itemCount: prev.itemCount, note: `A later run ${r.stopped ? "was stopped" : "paused"}; earlier complete coverage kept.` };
  return { ...base, status: "partial", note: `Run ${r.stopped ? "stopped" : "paused"} before the dataset was fully processed.` };
}

/** Write the coverage rows a finished run is responsible for. Exported for tests. */
export async function writeCoverage(dataset: IngestDataset, m: QualityMappings, r: CoverageIn): Promise<void> {
  const c = r.counters;
  const unavailableAll = (note: string) => ({ lastAttemptAt: r.now, status: "unavailable" as const, itemCount: 0, note });
  await upsertCoverage("global", "test_results", unavailableAll(`${NO_TEST_RESULTS_REASON}.`));
  if (dataset === "execution_snapshots") {
    if (r.status === "completed" && c.reportsWithPoints === 0) return void (await upsertCoverage("global", "test_reports", unavailableAll("No Test Completion Report with progress points exists.")));
    const clean = c.itemErrors === 0 && c.badPoints === 0 && c.inconsistentPoints === 0;
    const gap = [c.itemErrors ? `${c.itemErrors} row(s) failed` : "", c.badPoints ? `${c.badPoints} point(s) with a bad date or count skipped` : "", c.inconsistentPoints ? `${c.inconsistentPoints} point(s) with more run than planned skipped` : ""].filter(Boolean).join("; ");
    await upsertCoverage("global", "test_reports", await resolve("global", "test_reports", r, clean, c.reportsWithPoints, null, `Processed with gaps: ${gap || "unknown"}.`));
    return;
  }
  const g = mappingGaps(m);
  const clean = c.itemErrors === 0;
  const gap = `Processed with ${c.itemErrors} failed row(s).`;
  const projects = async (dataset: "jira_links" | "test_executions" | "defects", by: Map<string, number>, p: CoveragePatch) => {
    for (const [k, n] of by) await upsertCoverage(`project:${k}`, dataset, { ...p, itemCount: n });
  };

  if (g.tests) {
    await upsertCoverage("global", "jira_links", unavailableAll(g.tests));
    await upsertCoverage("global", "test_executions", unavailableAll(g.tests));
  } else {
    const links = await countRefsByProject(null);
    const lp = await resolve("global", "jira_links", r, clean, links.total, null, gap);
    await upsertCoverage("global", "jira_links", lp);
    await projects("jira_links", links.byProject, lp);
    const execs = await countIssuesByProject(m.test_execution_type);
    const ep = await resolve("global", "test_executions", r, clean, execs.total, null, gap);
    await upsertCoverage("global", "test_executions", ep);
    await projects("test_executions", execs.byProject, ep);
  }
  if (g.defects) {
    await upsertCoverage("global", "defects", unavailableAll(g.defects));
    await upsertCoverage("global", "history", unavailableAll(g.defects));
  } else {
    const defects = await countIssuesByProject(m.defect_type);
    const dp = await resolve("global", "defects", r, clean, defects.total, null, gap);
    await upsertCoverage("global", "defects", dp);
    await projects("defects", defects.byProject, dp);
    const h = await defectHistory(m.defect_type);
    if (h.total === 0) await upsertCoverage("global", "history", unavailableAll("No defect issue is in the synced data."));
    else await upsertCoverage("global", "history", { lastAttemptAt: r.now, status: h.complete === h.total ? "complete" : "partial", ...(h.complete === h.total ? { lastSuccessAt: r.now } : {}), itemCount: h.complete, note: h.complete === h.total ? null : `Complete changelog history for ${h.complete} of ${h.total} defect issues.` });
  }
}

// ---------------------------------------------------------------------------------------------------------------- listing

export type RunView = {
  id: number; dataset: string; mode: string; status: string; pauseReason: string | null; rowBudget: number; counters: Counters | null;
  lastError: string | null; startedAt: string; heartbeatAt: string; finishedAt: string | null;
};

/** Most recent runs (at most 50), newest first. `redact` hides the counters (they are project-wide figures) from restricted viewers. */
export async function listRuns(limit = 50, redact = false): Promise<RunView[]> {
  const rows = await prisma.qualitySyncRun.findMany({ orderBy: { id: "desc" }, take: Math.min(Math.max(limit, 1), 50) });
  return rows.map((r) => {
    const cp = (r.checkpoint ?? {}) as Checkpoint;
    return {
      id: r.id, dataset: r.dataset, mode: r.mode, status: r.status, pauseReason: cp.pauseReason ?? null, rowBudget: r.rowBudget,
      counters: redact ? null : { ...emptyCounters(), ...(r.counters as Partial<Counters>) },
      lastError: redact ? null : r.lastError, startedAt: r.startedAt.toISOString(), heartbeatAt: r.heartbeatAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null,
    };
  });
}
