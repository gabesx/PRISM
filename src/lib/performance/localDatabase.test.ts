import { describe, expect, it } from "vitest";
import { databaseUrlLooksLocal, shouldStartLocalSyncTicker } from "./localDatabase";

describe("databaseUrlLooksLocal", () => {
  it("treats localhost, loopback, and docker compose hosts as local", () => {
    expect(databaseUrlLooksLocal("postgresql://user:pass@localhost:5432/app")).toBe(true);
    expect(databaseUrlLooksLocal("postgres://user:pass@127.0.0.1:5432/app")).toBe(true);
    expect(databaseUrlLooksLocal("postgresql://user:pass@postgres:5432/app")).toBe(true);
    expect(databaseUrlLooksLocal("postgresql://user:pass@db:5432/app")).toBe(true);
  });

  it("treats Supabase and other remote hosts as not local", () => {
    expect(
      databaseUrlLooksLocal("postgresql://user:pass@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres")
    ).toBe(false);
    expect(databaseUrlLooksLocal("postgresql://user:pass@db.abcdefghijklmnop.supabase.co:5432/postgres")).toBe(
      false
    );
  });
});

describe("shouldStartLocalSyncTicker", () => {
  it("starts for a local database without opt-in", () => {
    expect(shouldStartLocalSyncTicker({ DATABASE_URL: "postgresql://localhost:5432/app" })).toMatchObject({
      start: true,
      reason: "ok",
    });
  });

  it("refuses a remote database unless explicitly opted in", () => {
    const denied = shouldStartLocalSyncTicker({
      DATABASE_URL: "postgresql://user:pass@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres",
    });
    expect(denied.start).toBe(false);
    expect(denied.reason).toBe("remote-without-opt-in");
    expect(denied.message).toContain("PERF_ENABLE_LOCAL_SYNC=1");

    const allowed = shouldStartLocalSyncTicker({
      DATABASE_URL: "postgresql://user:pass@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres",
      PERF_ENABLE_LOCAL_SYNC: "1",
    });
    expect(allowed.start).toBe(true);
  });
});
