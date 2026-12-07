import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const ran = { ran: false, reason: "not_due" as const };
vi.mock("@/lib/performance/scheduler", () => ({ runScheduledSyncIfDue: async () => ran }));
vi.mock("@/lib/scm/scheduler", () => ({ runScheduledScmSyncIfDue: async () => ran }));
vi.mock("@/lib/performance/confluenceScheduler", () => ({ runScheduledConfluenceSyncIfDue: async () => ran }));
vi.mock("@/lib/performance/digest", () => ({ runScheduledDigestIfDue: async () => ran }));
vi.mock("@/lib/performance/projectDigest", () => ({ runScheduledProjectDigestIfDue: async () => ran }));

const { GET } = await import("./route");

const call = (authorization?: string) =>
  GET(
    new NextRequest("http://localhost/api/cron/sync", {
      headers: authorization ? { authorization } : {},
    })
  );

describe("GET /api/cron/sync — auth", () => {
  beforeEach(() => {
    process.env.CRON_SECRET = "s3cret-value";
  });
  afterEach(() => {
    delete process.env.CRON_SECRET;
  });

  it("accepts the matching bearer token", async () => {
    expect((await call("Bearer s3cret-value")).status).toBe(200);
  });

  it.each([undefined, "", "Bearer wrong", "Bearer s3cret-value-and-more", "s3cret-value"])(
    "rejects %s",
    async (header) => {
      expect((await call(header)).status).toBe(401);
    }
  );

  it("rejects everything when CRON_SECRET is unset", async () => {
    delete process.env.CRON_SECRET;
    expect((await call("Bearer ")).status).toBe(401);
  });
});
