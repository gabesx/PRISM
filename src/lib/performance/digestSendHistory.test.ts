import { beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
const findMany = vi.fn();
vi.mock("@/lib/db", () => ({
  prisma: {
    digestSendRun: {
      create: (...args: unknown[]) => create(...args),
      findMany: (...args: unknown[]) => findMany(...args),
    },
  },
}));

import {
  DIGEST_ALERT_MIN_CONSECUTIVE_FAILURES,
  evaluateDigestHealth,
  loadRecentDigestHistory,
  recordDigestSend,
  type DigestSendHistoryRow,
} from "@/lib/performance/digestSendHistory";
import type { DigestSendLog } from "@/lib/performance/digest";

describe("recordDigestSend", () => {
  beforeEach(() => {
    create.mockReset();
    create.mockResolvedValue(undefined);
  });

  it("maps a successful send to status success and returns the log unchanged", async () => {
    const log: DigestSendLog = { at: "2026-09-13T01:00:00.000Z", ok: true, trigger: "cron", message: "Posted.", status: 200 };
    const result = await recordDigestSend("kpi", "2026-W37", new Date("2026-09-13T01:00:00.000Z"), log);
    expect(result).toBe(log);
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ digest: "kpi", trigger: "cron", status: "success", period: "2026-W37", httpStatus: 200, message: "Posted." }),
    });
  });

  it("maps a failed send to status failed", async () => {
    const log: DigestSendLog = { at: "x", ok: false, trigger: "cron", message: "boom" };
    await recordDigestSend("project_status", "2026-09-13", new Date(), log);
    expect(create.mock.calls[0][0].data).toMatchObject({ status: "failed", period: "2026-09-13" });
  });

  it("maps a skipped send to status skipped regardless of ok", async () => {
    const log: DigestSendLog = { at: "x", ok: true, skipped: true, trigger: "cron", message: "weekend" };
    await recordDigestSend("project_status", "2026-09-13", new Date(), log);
    expect(create.mock.calls[0][0].data).toMatchObject({ status: "skipped" });
  });

  it("truncates an overlong message before storing it", async () => {
    const log: DigestSendLog = { at: "x", ok: false, trigger: "manual", message: "x".repeat(3000) };
    await recordDigestSend("kpi", null, new Date(), log);
    expect((create.mock.calls[0][0].data.message as string).length).toBe(2_000);
  });
});

describe("loadRecentDigestHistory", () => {
  beforeEach(() => {
    findMany.mockReset();
  });

  it("splits kpi and project_status rows and shapes failed messages as errors", async () => {
    findMany
      .mockResolvedValueOnce([
        {
          id: 1,
          status: "failed",
          period: "2026-W37",
          trigger: "cron",
          startedAt: new Date("2026-09-13T01:00:00Z"),
          finishedAt: new Date("2026-09-13T01:00:02Z"),
          message: "Google Chat returned 404.",
        },
      ])
      .mockResolvedValueOnce([]);

    const history = await loadRecentDigestHistory();
    expect(history.kpi).toHaveLength(1);
    expect(history.kpi[0]).toMatchObject({ status: "failed", scope: "2026-W37", error: "Google Chat returned 404.", summaryLine: null, trigger: "cron" });
    expect(history.projectStatus).toEqual([]);
    expect(findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: { digest: "kpi" } }));
    expect(findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: { digest: "project_status" } }));
  });

  it("falls back to a placeholder scope when no period was recorded", async () => {
    findMany
      .mockResolvedValueOnce([
        {
          id: 2,
          status: "failed",
          period: null,
          trigger: "manual",
          startedAt: new Date(),
          finishedAt: new Date(),
          message: "No webhook saved.",
        },
      ])
      .mockResolvedValueOnce([]);
    const history = await loadRecentDigestHistory();
    expect(history.kpi[0].scope).toBe("(no period recorded)");
  });
});

describe("evaluateDigestHealth", () => {
  const NOW = new Date("2026-09-13T00:00:00Z");
  const row = (over: Partial<DigestSendHistoryRow>): DigestSendHistoryRow => ({
    id: 1,
    status: "success",
    scope: "2026-W37",
    mode: null,
    trigger: "cron",
    startedAt: "2026-09-01T00:00:00Z",
    finishedAt: "2026-09-01T00:00:02Z",
    summaryLine: "ok",
    error: null,
    ...over,
  });

  it("counts trailing cron failures and stops at the first success", () => {
    const rows = [
      row({ status: "failed", startedAt: "2026-09-10T00:00:00Z" }),
      row({ status: "failed", startedAt: "2026-09-08T00:00:00Z" }),
      row({ status: "success", startedAt: "2026-09-06T00:00:00Z" }),
      row({ status: "failed", startedAt: "2026-09-04T00:00:00Z" }),
    ];
    const health = evaluateDigestHealth(rows, { enabled: true, staleAfterHours: 999, now: NOW });
    expect(health.consecutiveCronFailures).toBe(2);
    expect(health.consecutiveCronFailures).toBeGreaterThanOrEqual(DIGEST_ALERT_MIN_CONSECUTIVE_FAILURES);
    expect(health.lastCronSuccessAt).toBe("2026-09-06T00:00:00Z");
  });

  it("ignores manual and skipped rows — they neither break nor extend the streak", () => {
    const rows = [
      row({ status: "failed", trigger: "cron", startedAt: "2026-09-10T00:00:00Z" }),
      row({ status: "success", trigger: "manual", startedAt: "2026-09-09T00:00:00Z" }),
      row({ status: "skipped", trigger: "cron", startedAt: "2026-09-08T00:00:00Z" }),
      row({ status: "failed", trigger: "cron", startedAt: "2026-09-06T00:00:00Z" }),
    ];
    const health = evaluateDigestHealth(rows, { enabled: true, staleAfterHours: 999, now: NOW });
    expect(health.consecutiveCronFailures).toBe(2);
  });

  it("is stale when the last cron success is older than the threshold", () => {
    const rows = [row({ status: "success", startedAt: "2026-08-01T00:00:00Z" })];
    const health = evaluateDigestHealth(rows, { enabled: true, staleAfterHours: 24, now: NOW });
    expect(health.stale).toBe(true);
    expect(health.hoursSinceLastCronSuccess).toBeGreaterThan(24);
  });

  it("is not stale when there is no cron history at all yet", () => {
    const health = evaluateDigestHealth([], { enabled: true, staleAfterHours: 24, now: NOW });
    expect(health.stale).toBe(false);
    expect(health.consecutiveCronFailures).toBe(0);
  });

  it("is never stale when the digest is disabled", () => {
    const rows = [row({ status: "failed", startedAt: "2026-01-01T00:00:00Z" })];
    const health = evaluateDigestHealth(rows, { enabled: false, staleAfterHours: 1, now: NOW });
    expect(health.stale).toBe(false);
  });
});
