import { describe, expect, it, vi } from "vitest";
import {
  MAX_ATTEMPTS,
  MAX_AUTO_WAIT_MS,
  OVERLAY_BATCH_SIZE,
  SERVER_RETRY_DELAY_MS,
  abortableSleep,
  chunkKeys,
  loadOverlay,
  parseRetryAfter,
  type Transport,
  type TransportResult,
} from "./qaOverlayLoader";

const keys = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `QAP-${from + i}`);
const ok = (ks: string[], seconds: number | null = 60): TransportResult => ({
  status: 200,
  retryAfter: null,
  body: { success: true, durations: Object.fromEntries(ks.map((k) => [k, { seconds }])) },
});
const res = (status: number, retryAfter: string | null = null, body: unknown = { success: false }): TransportResult => ({ status, retryAfter, body });

/** A scripted transport and a clock that only records how long it was asked to wait. */
function harness(script: Array<TransportResult | Error | ((ks: string[]) => TransportResult)>) {
  const calls: string[][] = [];
  const waits: number[] = [];
  let i = 0;
  const transport: Transport = async (ks) => {
    calls.push(ks);
    const next = script[Math.min(i++, script.length - 1)];
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next(ks) : next;
  };
  const sleep = async (ms: number) => void waits.push(ms);
  return { transport, sleep, calls, waits, signal: new AbortController().signal };
}

describe("parseRetryAfter", () => {
  it("reads seconds and HTTP dates, and nothing else", () => {
    expect(parseRetryAfter("5")).toBe(5000);
    expect(parseRetryAfter(" 60 ")).toBe(60_000);
    expect(parseRetryAfter(null)).toBeNull();
    expect(parseRetryAfter("soon")).toBeNull();
    expect(parseRetryAfter("-3")).toBeNull();
    expect(parseRetryAfter("Wed, 21 Oct 2026 07:28:10 GMT", Date.parse("Wed, 21 Oct 2026 07:28:00 GMT"))).toBe(10_000);
    expect(parseRetryAfter("Wed, 21 Oct 2026 07:28:00 GMT", Date.parse("Thu, 22 Oct 2026 00:00:00 GMT"))).toBe(0); // already past
    expect(parseRetryAfter("99999999")).toBe(3_600_000); // capped
  });
});

describe("chunkKeys", () => {
  it("splits into batches of at most 40", () => {
    expect(chunkKeys(keys(90)).map((c) => c.length)).toEqual([40, 40, 10]);
    expect(chunkKeys([])).toEqual([]);
    expect(OVERLAY_BATCH_SIZE).toBe(40);
  });
});

describe("loadOverlay", () => {
  it("loads every batch in order and reports each as it arrives", async () => {
    const h = harness([(ks) => ok(ks, 120)]);
    const seen: string[] = [];
    const out = await loadOverlay({ keys: keys(90), transport: h.transport, signal: h.signal, sleep: h.sleep, onBatch: (d) => seen.push(`${Object.keys(d).length}`) });
    expect(h.calls.map((c) => c.length)).toEqual([40, 40, 10]);
    expect(seen).toEqual(["40", "40", "10"]);
    expect(Object.keys(out.loaded)).toHaveLength(90);
    expect(out.failures).toEqual([]);
    expect(out.aborted).toBe(false);
    expect(h.waits).toEqual([]);
  });

  it("keeps duplicate keys out of the requests", async () => {
    const h = harness([(ks) => ok(ks)]);
    await loadOverlay({ keys: ["QAP-1", "QAP-1", "QAP-2"], transport: h.transport, signal: h.signal, sleep: h.sleep });
    expect(h.calls).toEqual([["QAP-1", "QAP-2"]]);
  });

  it("keeps zero, null and an unanswered key apart", async () => {
    const h = harness([{ status: 200, retryAfter: null, body: { success: true, durations: { "QAP-1": { seconds: 0 }, "QAP-2": { seconds: null } } } }]);
    const out = await loadOverlay({ keys: ["QAP-1", "QAP-2", "QAP-3"], transport: h.transport, signal: h.signal, sleep: h.sleep });
    expect(out.loaded).toEqual({ "QAP-1": 0, "QAP-2": null }); // 0 and "no data" are answers…
    expect("QAP-3" in out.loaded).toBe(false); // …a key the server did not answer is neither
    expect(out.failures).toEqual([]); // and that is not a failure (Jira may simply not be configured)
  });

  it("an empty answer (nothing refined) is not a failure", async () => {
    const h = harness([{ status: 200, retryAfter: null, body: { success: true, durations: {} } }]);
    const out = await loadOverlay({ keys: keys(3), transport: h.transport, signal: h.signal, sleep: h.sleep });
    expect(out).toMatchObject({ loaded: {}, failures: [] });
  });

  describe("partial failure", () => {
    it("a failed batch does not discard the batches that worked, and is reported with its keys", async () => {
      const h = harness([(ks) => ok(ks), res(400), (ks) => ok(ks)]);
      const out = await loadOverlay({ keys: keys(90), transport: h.transport, signal: h.signal, sleep: h.sleep });
      expect(Object.keys(out.loaded)).toHaveLength(50); // batches 1 and 3
      expect(out.failures).toHaveLength(1);
      expect(out.failures[0]).toMatchObject({ keys: keys(40, 41), reason: "rejected", status: 400, attempts: 1, skipped: false });
      expect(out.loaded["QAP-41"]).toBeUndefined(); // an unavailable key is not recorded as anything
    });

    it("a rejected request (4xx) is never retried", async () => {
      for (const status of [400, 401, 403, 413, 422]) {
        const h = harness([res(status)]);
        const out = await loadOverlay({ keys: keys(2), transport: h.transport, signal: h.signal, sleep: h.sleep });
        expect(h.calls, String(status)).toHaveLength(1);
        expect(out.failures[0]).toMatchObject({ reason: "rejected", status });
      }
    });

    it("a server error is retried once, after a pause, and succeeds if the retry does", async () => {
      const h = harness([res(500), (ks) => ok(ks)]);
      const out = await loadOverlay({ keys: keys(3), transport: h.transport, signal: h.signal, sleep: h.sleep });
      expect(h.calls).toHaveLength(2);
      expect(h.waits).toEqual([SERVER_RETRY_DELAY_MS]);
      expect(out.failures).toEqual([]);
      expect(Object.keys(out.loaded)).toHaveLength(3);
    });

    it("a server error that persists, or a dropped connection, is reported after one retry", async () => {
      const a = harness([res(503), res(503)]);
      expect((await loadOverlay({ keys: keys(2), transport: a.transport, signal: a.signal, sleep: a.sleep })).failures[0]).toMatchObject({ reason: "server", status: 503, attempts: 2 });
      const b = harness([new TypeError("fetch failed")]);
      const out = await loadOverlay({ keys: keys(2), transport: b.transport, signal: b.signal, sleep: b.sleep });
      expect(b.calls).toHaveLength(2);
      expect(out.failures[0]).toMatchObject({ reason: "network", status: null, attempts: 2 });
    });

    it("a 200 whose body cannot be read is a failure, not an empty success, and is not retried", async () => {
      for (const body of [null, "<html>", { success: false }, { success: true }, { success: true, durations: "x" }]) {
        const h = harness([{ status: 200, retryAfter: null, body }]);
        const out = await loadOverlay({ keys: keys(2), transport: h.transport, signal: h.signal, sleep: h.sleep });
        expect(out.failures[0], JSON.stringify(body)).toMatchObject({ reason: "server", status: 200, attempts: 1 });
        expect(h.calls).toHaveLength(1);
      }
    });

    it("drops non-numeric durations instead of inventing zeros", async () => {
      const h = harness([{ status: 200, retryAfter: null, body: { success: true, durations: { "QAP-1": { seconds: "12" }, "QAP-2": { seconds: Number.NaN }, "QAP-3": null, "QAP-4": { seconds: 7 } } } }]);
      expect((await loadOverlay({ keys: keys(4), transport: h.transport, signal: h.signal, sleep: h.sleep })).loaded).toEqual({ "QAP-4": 7 });
    });
  });

  describe("429 and Retry-After", () => {
    it("waits out a short Retry-After exactly as told, then retries", async () => {
      const h = harness([res(429, "3"), (ks) => ok(ks)]);
      const out = await loadOverlay({ keys: keys(2), transport: h.transport, signal: h.signal, sleep: h.sleep });
      expect(h.waits).toEqual([3000]);
      expect(h.calls).toHaveLength(2);
      expect(out.failures).toEqual([]);
    });

    it("without a Retry-After, waits a short default", async () => {
      const h = harness([res(429), (ks) => ok(ks)]);
      await loadOverlay({ keys: keys(2), transport: h.transport, signal: h.signal, sleep: h.sleep });
      expect(h.waits).toEqual([2000]);
    });

    it("does not sit through a long Retry-After (the 60 s window): reports it with the time to come back, and sends nothing more", async () => {
      const h = harness([res(429, "60")]);
      const out = await loadOverlay({ keys: keys(90), transport: h.transport, signal: h.signal, sleep: h.sleep });
      expect(h.calls).toHaveLength(1); // not retried, and the other two batches were never sent
      expect(h.waits).toEqual([]);
      expect(out.failures).toHaveLength(3);
      expect(out.failures[0]).toMatchObject({ reason: "rate_limited", retryAfterMs: 60_000, skipped: false, attempts: 1, keys: keys(40) });
      expect(out.failures.slice(1).map((f) => ({ n: f.keys.length, skipped: f.skipped, retryAfterMs: f.retryAfterMs }))).toEqual([
        { n: 40, skipped: true, retryAfterMs: 60_000 },
        { n: 10, skipped: true, retryAfterMs: 60_000 },
      ]);
      expect(out.failures.flatMap((f) => f.keys)).toHaveLength(90); // every key is accounted for
    });

    it("is bounded: a server that keeps answering 429 gets at most 3 tries and a bounded wait, then the rest is skipped", async () => {
      const h = harness([res(429, "5")]);
      const out = await loadOverlay({ keys: keys(90), transport: h.transport, signal: h.signal, sleep: h.sleep });
      expect(h.calls).toHaveLength(MAX_ATTEMPTS); // 3 tries of the first batch, and no other batch
      expect(h.waits).toEqual([5000, 5000]);
      expect(out.failures[0]).toMatchObject({ reason: "rate_limited", attempts: MAX_ATTEMPTS });
      expect(out.failures.slice(1).every((f) => f.skipped)).toBe(true);
    });

    it("a Retry-After just at the limit is waited, one past it is not", async () => {
      const at = harness([res(429, String(MAX_AUTO_WAIT_MS / 1000)), (ks) => ok(ks)]);
      await loadOverlay({ keys: keys(1), transport: at.transport, signal: at.signal, sleep: at.sleep });
      expect(at.calls).toHaveLength(2);
      const past = harness([res(429, String(MAX_AUTO_WAIT_MS / 1000 + 1))]);
      const out = await loadOverlay({ keys: keys(1), transport: past.transport, signal: past.signal, sleep: past.sleep });
      expect(past.calls).toHaveLength(1);
      expect(out.failures[0].retryAfterMs).toBe(MAX_AUTO_WAIT_MS + 1000);
    });

    it("the total automatic wait for one batch is capped", async () => {
      const h = harness([res(429, "10")]);
      await loadOverlay({ keys: keys(1), transport: h.transport, signal: h.signal, sleep: h.sleep });
      expect(h.waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(20_000);
    });
  });

  describe("abort (navigation / unmount)", () => {
    it("stops before the next batch and reports aborted, keeping what arrived", async () => {
      const ctl = new AbortController();
      const h = harness([(ks) => ok(ks)]);
      const out = await loadOverlay({
        keys: keys(90),
        transport: h.transport,
        signal: ctl.signal,
        sleep: h.sleep,
        onBatch: () => ctl.abort(), // navigates away right after the first batch lands
      });
      expect(out.aborted).toBe(true);
      expect(h.calls).toHaveLength(1);
      expect(Object.keys(out.loaded)).toHaveLength(40);
    });

    it("an abort during a Retry-After pause ends the pause at once and makes no further request", async () => {
      vi.useFakeTimers();
      try {
        const ctl = new AbortController();
        const h = harness([res(429, "8")]);
        const p = loadOverlay({ keys: keys(2), transport: h.transport, signal: ctl.signal }); // the real, abortable sleep
        await vi.advanceTimersByTimeAsync(1000);
        ctl.abort();
        const out = await p;
        expect(out.aborted).toBe(true);
        expect(h.calls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(20_000);
        expect(h.calls).toHaveLength(1); // nothing wakes up later
      } finally {
        vi.useRealTimers();
      }
    });

    it("a request that rejects because it was aborted is not a failure", async () => {
      const ctl = new AbortController();
      const transport: Transport = async () => {
        ctl.abort();
        throw new DOMException("aborted", "AbortError");
      };
      const out = await loadOverlay({ keys: keys(3), transport, signal: ctl.signal, sleep: async () => undefined });
      expect(out).toMatchObject({ aborted: true, failures: [] });
    });

    it("starting already aborted sends nothing", async () => {
      const ctl = new AbortController();
      ctl.abort();
      const h = harness([(ks) => ok(ks)]);
      expect((await loadOverlay({ keys: keys(3), transport: h.transport, signal: ctl.signal, sleep: h.sleep })).aborted).toBe(true);
      expect(h.calls).toEqual([]);
    });
  });

  it("abortableSleep resolves after the delay and rejects on abort", async () => {
    vi.useFakeTimers();
    try {
      const ctl = new AbortController();
      const done = vi.fn();
      void abortableSleep(1000, ctl.signal).then(done);
      await vi.advanceTimersByTimeAsync(999);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2);
      expect(done).toHaveBeenCalled();
      const c2 = new AbortController();
      const p = abortableSleep(1000, c2.signal);
      c2.abort();
      await expect(p).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      vi.useRealTimers();
    }
  });
});
