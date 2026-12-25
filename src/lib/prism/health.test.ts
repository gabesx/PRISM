import { describe, expect, it } from "vitest";
import { judgeHealth, parsePermissions, permissionDrift, STALE_OK_MS, type HealthInput } from "./health";

const now = new Date("2026-11-07T10:00:00Z");
const base: HealthInput = {
  credentialsOk: true,
  webhookSecretOk: true,
  accountChosen: true,
  installations: [{ status: "active", lastErrorCode: null, lastOkAt: new Date(now.getTime() - 60_000), drift: [] }],
  inbox: { failed: 0, oldestPendingSeconds: null },
  now,
};

describe("permissionDrift", () => {
  it("is empty for exactly the Phase A permission set", () => {
    expect(permissionDrift({ metadata: "read" })).toEqual([]);
  });
  it("flags any write permission, extra scope or missing metadata", () => {
    expect(permissionDrift({ metadata: "read", pull_requests: "write" })).toEqual(["pull_requests:write"]);
    expect(permissionDrift({ metadata: "write" })).toEqual(["metadata:write"]);
    expect(permissionDrift({})).toEqual(["metadata:missing (expected read)"]);
    expect(permissionDrift({ metadata: "read", contents: "read", issues: "write" })).toEqual(["issues:write"]); // Contents: read alone is the GitHub Docs addition, not drift
    expect(permissionDrift({ metadata: "read", contents: "write" })).toEqual(["contents:write"]);
  });
});

describe("judgeHealth", () => {
  it("is ok when everything is configured, fresh and clean", () => {
    expect(judgeHealth(base)).toEqual({ state: "ok", reasons: [] });
  });
  it("is not_configured, with the reasons, when a deployment value or the account is missing", () => {
    for (const patch of [{ credentialsOk: false }, { webhookSecretOk: false }, { accountChosen: false }]) {
      const r = judgeHealth({ ...base, ...patch });
      expect(r.state).toBe("not_configured");
      expect(r.reasons.length).toBeGreaterThan(0);
    }
  });
  it("is error for an inactive installation, a failed check, or a permission beyond Phase A", () => {
    expect(judgeHealth({ ...base, installations: [{ ...base.installations[0], status: "suspended" }] }).state).toBe("error");
    expect(judgeHealth({ ...base, installations: [{ ...base.installations[0], lastErrorCode: "forbidden" }] }).state).toBe("error");
    expect(judgeHealth({ ...base, installations: [{ ...base.installations[0], drift: ["contents:write"] }] }).state).toBe("error");
  });
  it("is degraded when no installation exists, the last success is stale, or the inbox is stuck or has failures", () => {
    expect(judgeHealth({ ...base, installations: [] }).state).toBe("degraded");
    expect(judgeHealth({ ...base, installations: [{ ...base.installations[0], lastOkAt: new Date(now.getTime() - STALE_OK_MS - 1) }] }).state).toBe("degraded");
    expect(judgeHealth({ ...base, inbox: { failed: 2, oldestPendingSeconds: null } }).state).toBe("degraded");
    expect(judgeHealth({ ...base, inbox: { failed: 0, oldestPendingSeconds: 16 * 60 } }).state).toBe("degraded");
  });
});

import { permissionVerdict } from "./health";

describe("permissionVerdict: exactly one approved read-only set", () => {
  const A = { metadata: "read" };
  const B = { metadata: "read", pull_requests: "read", checks: "read", statuses: "read" };
  it("accepts exactly Phase A and exactly Phase B", () => {
    expect(permissionVerdict(A)).toEqual({ matches: "A", drift: [], docs: false });
    expect(permissionVerdict(B)).toEqual({ matches: "B", drift: [], docs: false });
  });
  it("rejects every write level, including on an approved permission", () => {
    for (const bad of [{ ...B, pull_requests: "write" }, { ...B, checks: "write" }, { ...B, statuses: "write" }, { ...A, metadata: "write" }, { ...B, pull_requests: "admin" }]) {
      const v = permissionVerdict(bad);
      expect(v.matches, JSON.stringify(bad)).toBeNull();
      expect(v.drift.length).toBeGreaterThan(0);
    }
  });
  it("rejects any extra permission, however harmless it looks, and names it", () => {
    for (const extra of ["issues", "members", "administration", "actions", "workflows", "organization_projects", "deployments"]) {
      for (const base of [A, B]) {
        const v = permissionVerdict({ ...base, [extra]: "read" });
        expect(v.matches, `${extra} on ${Object.keys(base).length}`).toBeNull();
        expect(v.drift).toContain(`${extra}:read`);
      }
    }
  });
  it("accepts Contents: read on top of set A or B (GitHub Docs) without changing which set matches, and reports it", () => {
    expect(permissionVerdict({ ...A, contents: "read" })).toEqual({ matches: "A", drift: [], docs: true });
    expect(permissionVerdict({ ...B, contents: "read" })).toEqual({ matches: "B", drift: [], docs: true });
    expect(permissionVerdict(A)).toMatchObject({ matches: "A", docs: false });
    expect(permissionVerdict({ metadata: "read", pull_requests: "read", contents: "read" }).matches).toBeNull(); // a partial Phase B is still not Phase B
  });
  it("Contents at any level above read is still drift, and Contents alone does not make a valid installation", () => {
    for (const level of ["write", "admin"]) {
      for (const base of [A, B]) {
        const v = permissionVerdict({ ...base, contents: level });
        expect(v.matches).toBeNull();
        expect(v.drift).toContain(`contents:${level}`);
        expect(v.docs).toBe(false);
      }
    }
    expect(permissionVerdict({ contents: "read" }).matches).toBeNull(); // metadata is missing
    // Artifact metadata: read is accepted on top of either set, with or without Contents; any other level of it is drift.
    expect(permissionVerdict({ ...B, artifact_metadata: "read" })).toEqual({ matches: "B", drift: [], docs: false });
    expect(permissionVerdict({ ...A, artifact_metadata: "read" })).toEqual({ matches: "A", drift: [], docs: false });
    expect(permissionVerdict({ ...B, contents: "read", artifact_metadata: "read" })).toEqual({ matches: "B", drift: [], docs: true });
    expect(permissionVerdict({ ...B, artifact_metadata: "write" }).drift).toContain("artifact_metadata:write");
    expect(permissionVerdict({ ...B, artifact_metadata: "write" }).matches).toBeNull();
    expect(permissionVerdict({ ...B, artifact_metadata: "read", issues: "read" }).drift).toEqual(["issues:read"]); // only that one extra is tolerated
  });
  it("rejects a Phase B set with any one permission missing (partial approval is not Phase B) and says which", () => {
    for (const drop of ["pull_requests", "checks", "statuses"]) {
      const partial = Object.fromEntries(Object.entries(B).filter(([k]) => k !== drop));
      const v = permissionVerdict(partial);
      expect(v.matches, drop).toBeNull();
      expect(v.drift.join(" ")).toContain(drop);
    }
    expect(permissionVerdict({}).matches).toBeNull();
  });
  it("judges health: Phase B permissions are fine while sync is off, required while it is on, and write permissions are always an error", () => {
    const inst = (permissionSet: "A" | "B" | null, drift: string[] = []) => ({ status: "active", lastErrorCode: null, lastOkAt: new Date(now.getTime() - 60_000), drift, permissionSet });
    expect(judgeHealth({ ...base, installations: [inst("B")] }).state).toBe("ok");
    expect(judgeHealth({ ...base, syncEnabled: true, installations: [inst("B")] }).state).toBe("ok");
    const needsB = judgeHealth({ ...base, syncEnabled: true, installations: [inst("A")] });
    expect(needsB.state).toBe("error");
    expect(needsB.reasons.join(" ")).toContain("Phase B read permissions");
    expect(judgeHealth({ ...base, syncEnabled: false, installations: [inst("A")] }).state).toBe("ok");
    expect(judgeHealth({ ...base, installations: [inst(null, ["pull_requests:write"])] }).state).toBe("error");
  });
});

describe("judgeHealth: pull request sync", () => {
  const repo = { fullName: "o/wms", status: "ok", lastErrorCode: null, lastSuccessAt: new Date(now.getTime() - 60_000).toISOString(), pausedUntil: null };
  const judge = (over: Partial<Record<keyof typeof repo, string>>, deadLetters = 0, syncEnabled = true) =>
    judgeHealth({ ...base, installations: [{ ...base.installations[0], permissionSet: "B" }], syncEnabled, sync: { repositories: [{ ...repo, ...over }], deadLetters } });

  it("is ok while every repository syncs, and names the repository and the code when one fails", () => {
    expect(judge({})).toEqual({ state: "ok", reasons: [] });
    const failed = judge({ status: "error", lastErrorCode: "forbidden" });
    expect(failed.state).toBe("error");
    expect(failed.reasons).toEqual(["o/wms: the last pull request sync failed (forbidden)."]);
  });
  it("is degraded when a repository is paused or stale, or refreshes were given up; a first backfill still running is not stale", () => {
    expect(judge({ status: "paused", lastErrorCode: "rate_limited", pausedUntil: new Date(now.getTime() + 60_000).toISOString() }).state).toBe("degraded");
    expect(judge({ lastSuccessAt: new Date(now.getTime() - STALE_OK_MS - 1).toISOString() }).state).toBe("degraded");
    expect(judge({}, 3).reasons).toEqual(["3 pull request refreshes were given up after repeated failures."]);
    expect(judgeHealth({ ...base, syncEnabled: true, installations: [{ ...base.installations[0], permissionSet: "B" }], sync: { repositories: [{ ...repo, status: "backfilling", lastSuccessAt: null }], deadLetters: 0 } }).state).toBe("ok");
  });
  it("says nothing about sync while it is switched off", () => {
    expect(judge({ status: "error", lastErrorCode: "forbidden" }, 3, false).state).toBe("ok");
  });
});

describe("parsePermissions", () => {
  it("reads the stored JSON; nothing stored, or something unreadable, means none held", () => {
    expect(parsePermissions('{"metadata":"read"}')).toEqual({ metadata: "read" });
    for (const bad of [null, "", "not json", "null", "5"]) expect(parsePermissions(bad)).toEqual({});
  });
});
