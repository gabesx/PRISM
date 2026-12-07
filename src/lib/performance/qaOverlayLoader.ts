/**
 * Loads the refined in-progress durations for the QA Rituals board, a batch of keys at a time, without ever
 * turning an unavailable answer into a duration.
 *
 * A key ends up in exactly one of three states, and the caller must keep them apart:
 *  - loaded: the server answered; `seconds` is a number (including 0) or null ("no data");
 *  - unavailable: its batch failed (listed in `failures`); nothing is recorded for it, so the board keeps showing the stored value;
 *  - not refined: the server answered 200 without an entry for it (for example Jira is not configured); also nothing recorded, no failure.
 *
 * Bounded retrying, so a struggling server is never hammered: batches go one after another; each batch is tried at most
 * MAX_ATTEMPTS times; a 429 is retried only if its Retry-After is at most MAX_AUTO_WAIT_MS and the batch's total waiting stays within
 * MAX_TOTAL_WAIT_MS (the sign-in style 60 s window is NOT waited out: the batch is reported unavailable with the time to
 * come back); a server error or dropped connection is retried once; a rejected request (4xx other than 429) never. After a
 * batch that ends rate limited, the remaining batches are not sent at all: they are reported unavailable as skipped.
 */

export const OVERLAY_BATCH_SIZE = 40;
export const MAX_ATTEMPTS = 3;
export const MAX_AUTO_WAIT_MS = 10_000;
export const MAX_TOTAL_WAIT_MS = 20_000;
export const SERVER_RETRY_DELAY_MS = 1_500;
const DEFAULT_429_WAIT_MS = 2_000;
const MAX_REPORTED_RETRY_AFTER_MS = 3_600_000;

export type FailureReason = "rate_limited" | "server" | "network" | "rejected";
export type BatchFailure = {
  keys: string[];
  reason: FailureReason;
  status: number | null;
  /** How long the server asked us to wait, when it said. */
  retryAfterMs: number | null;
  attempts: number;
  /** Never sent, because an earlier batch was told to back off. */
  skipped: boolean;
};
export type Durations = Record<string, number | null>;
export type TransportResult = { status: number; retryAfter: string | null; body: unknown };
/** One request for up to OVERLAY_BATCH_SIZE keys. Rejects on a network error or when aborted. */
export type Transport = (keys: string[], signal: AbortSignal) => Promise<TransportResult>;
export type Sleep = (ms: number, signal: AbortSignal) => Promise<void>;

export const chunkKeys = (keys: readonly string[], size = OVERLAY_BATCH_SIZE): string[][] => {
  const out: string[][] = [];
  for (let i = 0; i < keys.length; i += size) out.push(keys.slice(i, i + size));
  return out;
};

/** Retry-After as milliseconds: delta-seconds or an HTTP date. null when absent or unreadable. */
export function parseRetryAfter(value: string | null, nowMs: number = Date.now()): number | null {
  if (value === null) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Math.min(Number(v) * 1000, MAX_REPORTED_RETRY_AFTER_MS);
  if (!/[a-z]/i.test(v)) return null; // an HTTP date names its month; "-3" or "1e3" are not dates
  const at = Date.parse(v);
  if (Number.isNaN(at)) return null;
  return Math.min(Math.max(at - nowMs, 0), MAX_REPORTED_RETRY_AFTER_MS);
}

export const abortableSleep: Sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException("aborted", "AbortError"));
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new DOMException("aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });

const isAbort = (e: unknown) => e instanceof Error && e.name === "AbortError";

function readDurations(body: unknown): Durations | null {
  const b = body as { success?: unknown; durations?: unknown } | null;
  if (!b || b.success !== true || typeof b.durations !== "object" || b.durations === null) return null;
  const out: Durations = {};
  for (const [key, v] of Object.entries(b.durations as Record<string, unknown>)) {
    const seconds = (v as { seconds?: unknown } | null)?.seconds;
    if (seconds === null || (typeof seconds === "number" && Number.isFinite(seconds))) out[key] = seconds;
  }
  return out;
}

type BatchOutcome = { ok: true; durations: Durations } | { ok: false; failure: BatchFailure } | { aborted: true };

async function runBatch(keys: string[], transport: Transport, signal: AbortSignal, sleep: Sleep): Promise<BatchOutcome> {
  let waited = 0;
  let last: Omit<BatchFailure, "keys" | "attempts" | "skipped"> = { reason: "network", status: null, retryAfterMs: null };
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (signal.aborted) return { aborted: true };
    let res: TransportResult;
    try {
      res = await transport(keys, signal);
    } catch (e) {
      if (isAbort(e) || signal.aborted) return { aborted: true };
      last = { reason: "network", status: null, retryAfterMs: null };
      if (attempt < 2) {
        try { await sleep(SERVER_RETRY_DELAY_MS, signal); } catch { return { aborted: true }; }
        continue;
      }
      break;
    }
    if (res.status === 200) {
      const durations = readDurations(res.body);
      if (durations) return { ok: true, durations };
      last = { reason: "server", status: 200, retryAfterMs: null };
      break; // an answer we cannot read will not improve by asking again
    }
    if (res.status === 429) {
      const asked = parseRetryAfter(res.retryAfter);
      last = { reason: "rate_limited", status: 429, retryAfterMs: asked };
      const wait = asked ?? DEFAULT_429_WAIT_MS;
      if (attempt >= MAX_ATTEMPTS || wait > MAX_AUTO_WAIT_MS || waited + wait > MAX_TOTAL_WAIT_MS) break;
      waited += wait;
      try { await sleep(wait, signal); } catch { return { aborted: true }; }
      continue;
    }
    if (res.status >= 500) {
      last = { reason: "server", status: res.status, retryAfterMs: null };
      if (attempt < 2) {
        try { await sleep(SERVER_RETRY_DELAY_MS, signal); } catch { return { aborted: true }; }
        continue;
      }
      break;
    }
    last = { reason: "rejected", status: res.status, retryAfterMs: null };
    break; // 4xx: asking again changes nothing
  }
  return { ok: false, failure: { keys, ...last, attempts: 0, skipped: false } };
}

export type LoadResult = { loaded: Durations; failures: BatchFailure[]; aborted: boolean };

/** Load `keys` batch by batch. Never throws: an abort is reported as `aborted: true`. */
export async function loadOverlay(opts: {
  keys: readonly string[];
  transport: Transport;
  signal: AbortSignal;
  sleep?: Sleep;
  /** Called with each batch's durations as soon as they arrive. */
  onBatch?: (durations: Durations) => void;
}): Promise<LoadResult> {
  const sleep = opts.sleep ?? abortableSleep;
  const loaded: Durations = {};
  const failures: BatchFailure[] = [];
  const batches = chunkKeys([...new Set(opts.keys)]);
  for (let i = 0; i < batches.length; i++) {
    if (opts.signal.aborted) return { loaded, failures, aborted: true };
    let attempts = 0;
    const counting: Transport = (k, s) => {
      attempts++;
      return opts.transport(k, s);
    };
    const out = await runBatch(batches[i], counting, opts.signal, sleep);
    if ("aborted" in out) return { loaded, failures, aborted: true };
    if (out.ok) {
      Object.assign(loaded, out.durations);
      opts.onBatch?.(out.durations);
      continue;
    }
    failures.push({ ...out.failure, attempts });
    // Rate limited and still refused after all we are willing to do (a long Retry-After, or the retries ran out):
    // do not send the rest, report it. The next batches would only be refused too.
    if (out.failure.reason === "rate_limited") {
      for (const rest of batches.slice(i + 1)) failures.push({ keys: rest, reason: "rate_limited", status: 429, retryAfterMs: out.failure.retryAfterMs, attempts: 0, skipped: true });
      break;
    }
  }
  return { loaded, failures, aborted: false };
}
