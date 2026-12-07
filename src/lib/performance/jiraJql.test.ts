import { describe, expect, it } from "vitest";
import {
  jiraSyncJql,
  jiraSyncWindow,
  liveSearchJql,
} from "@/lib/performance/jiraJql";

describe("liveSearchJql", () => {
  it("scopes a full sync on created, with no end date", () => {
    expect(liveSearchJql("2026-08-15", null, "created")).toBe(
      'created >= "2026-08-15" ORDER BY created DESC'
    );
  });

  it("scopes an incremental sync on updated, including a relative window", () => {
    expect(liveSearchJql("-45m", null, "updated")).toBe(
      'updated >= "-45m" ORDER BY created DESC'
    );
  });

  it("adds an inclusive end bound when one is given", () => {
    expect(liveSearchJql("2026-08-15", "2026-08-29", "created")).toBe(
      'created >= "2026-08-15" AND created <= "2026-08-29 23:59" ORDER BY created DESC'
    );
  });
});

describe("jiraSyncWindow", () => {
  const now = new Date("2026-08-29T04:00:00Z");

  it("uses a 14-day created pull when nothing has synced yet", () => {
    const w = jiraSyncWindow(null, now);
    expect(w).toEqual({ mode: "full", start: "2026-08-15" });
    expect(jiraSyncJql(w)).toBe('created >= "2026-08-15" ORDER BY created DESC');
  });

  it("floors incremental updated to 3 days so a daily cron still covers yesterday", () => {
    const w = jiraSyncWindow("2026-08-29T03:31:00Z", now);
    expect(w).toEqual({ mode: "incremental", start: "-3d" });
    expect(jiraSyncJql(w)).toBe('updated >= "-3d" ORDER BY created DESC');
  });

  it("widens past 3 days when the last sync is older than that", () => {
    const w = jiraSyncWindow("2026-08-24T04:00:00Z", now);
    expect(w).toEqual({ mode: "incremental", start: "-6d" });
  });

  it("falls back to a 14-day created pull after a week without a sync", () => {
    const w = jiraSyncWindow("2026-08-20T04:00:00Z", now);
    expect(w).toEqual({ mode: "full", start: "2026-08-15" });
  });
});
