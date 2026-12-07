import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSetting = vi.fn();
const setSetting = vi.fn();
const getPerfConfig = vi.fn();
const collectProjectStatus = vi.fn();
const loadProjectStatusConfig = vi.fn();
const recordDigestSend = vi.fn();

vi.mock("@/lib/settings", () => ({
  getSetting: (...args: unknown[]) => getSetting(...args),
  setSetting: (...args: unknown[]) => setSetting(...args),
}));

vi.mock("@/lib/performance/digestSendHistory", () => ({
  recordDigestSend: (...args: unknown[]) => recordDigestSend(...args),
}));

vi.mock("@/lib/performance/config", () => ({
  getPerfConfig: (...args: unknown[]) => getPerfConfig(...args),
}));

vi.mock("@/lib/performance/projectStatus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/performance/projectStatus")>();
  return {
    ...actual,
    collectProjectStatus: (...args: unknown[]) => collectProjectStatus(...args),
    loadProjectStatusConfig: (...args: unknown[]) => loadProjectStatusConfig(...args),
  };
});

import { sendProjectStatusNow } from "@/lib/performance/projectDigest";
import { PROJECT_STATUS_DEFAULTS } from "@/lib/performance/projectStatus";

describe("sendProjectStatusNow — threading", () => {
  const webhook = "https://chat.googleapis.com/v1/spaces/x/messages?key=k&token=t";

  beforeEach(() => {
    getSetting.mockReset();
    setSetting.mockReset();
    getPerfConfig.mockReset();
    collectProjectStatus.mockReset();
    loadProjectStatusConfig.mockReset();
    recordDigestSend.mockReset();
    recordDigestSend.mockImplementation(
      async (_kind: string, _period: string | null, _startedAt: Date, log: unknown) => log
    );

    getSetting.mockImplementation(async (key: string) => {
      if (key === "performance.digest.webhook_url") return webhook;
      if (key === "jira.url") return "https://jira.example.com";
      if (key === "performance.last_sync_at") return "2026-08-17T01:04:00.000Z";
      return null;
    });
    setSetting.mockResolvedValue(undefined);
    getPerfConfig.mockResolvedValue({
      useIndonesianHolidays: false,
      indonesianHolidays: [],
    });
    loadProjectStatusConfig.mockResolvedValue({
      ...PROJECT_STATUS_DEFAULTS,
      cadence: "daily",
      epicsPerProject: 5,
    });
    collectProjectStatus.mockResolvedValue({
      since: new Date("2026-08-16T17:00:00Z"),
      until: new Date("2026-08-17T17:00:00Z"),
      usedCalendarFallback: false,
      projects: [
        {
          projectKey: "OPK",
          changed: 2,
          shipped: 1,
          inProgress: 0,
          testing: 0,
          acceptance: 0,
          todo: 0,
          epics: [],
          stuck: [],
          awaitingTest: [],
          pendingTestExecutions: 0,
          pendingTestExecutionIssues: [],
          inProgressTestExecutions: 0,
          inProgressTestExecutionIssues: [],
          testingTestExecutions: 0,
          testingTestExecutionIssues: [],
          inProgressIssues: [],
          acceptanceIssues: [],
          todoIssues: [],
        },
        {
          projectKey: "CSE",
          changed: 1,
          shipped: 0,
          inProgress: 1,
          testing: 0,
          acceptance: 0,
          todo: 0,
          pendingTestExecutions: 0,
          pendingTestExecutionIssues: [],
          inProgressTestExecutions: 0,
          inProgressTestExecutionIssues: [],
          testingTestExecutions: 0,
          testingTestExecutionIssues: [],
          inProgressIssues: [],
          acceptanceIssues: [],
          todoIssues: [],
          epics: [],
          stuck: [],
          awaitingTest: [],
        },
      ],
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("posts the overview then one threaded reply per project", async () => {
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => "" });
    vi.stubGlobal("fetch", fetchSpy);

    const log = await sendProjectStatusNow("manual");
    expect(log.ok).toBe(true);
    expect(log.message).toContain("Threaded 2 project replies");
    expect(fetchSpy).toHaveBeenCalledTimes(3);

    const urls = fetchSpy.mock.calls.map((c) => c[0] as string);
    for (const url of urls) {
      expect(url).toContain("messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD");
    }

    const bodies = fetchSpy.mock.calls.map((c) => JSON.parse(c[1].body as string));
    expect(bodies[0].text).toContain("Daily project status");
    expect(bodies[0].cardsV2).toHaveLength(1);
    expect(bodies[0].thread.threadKey).toMatch(/^project-status-daily-2026-08-18-/);
    expect(bodies[1].thread.threadKey).toBe(bodies[0].thread.threadKey);
    expect(bodies[2].thread.threadKey).toBe(bodies[0].thread.threadKey);
    expect((bodies[1].cardsV2[0] as { card: { header: { title: string } } }).card.header.title).toBe(
      "OPK"
    );
    expect((bodies[2].cardsV2[0] as { card: { header: { title: string } } }).card.header.title).toBe(
      "CSE"
    );
  });

  it("fails the send when the parent post fails, without posting replies", async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => '{"error":"boom"}',
    });
    vi.stubGlobal("fetch", fetchSpy);

    const log = await sendProjectStatusNow("manual");
    expect(log.ok).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(log.message).toContain("500");
  });

  it("reports partial failure when some project replies fail", async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => "" })
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => "" })
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: async () => '{"error":"bad"}',
      });
    vi.stubGlobal("fetch", fetchSpy);

    const log = await sendProjectStatusNow("manual");
    expect(log.ok).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(log.message).toContain("1 of 2 project replies failed");
    expect(log.message).toContain("CSE");
  });
});
