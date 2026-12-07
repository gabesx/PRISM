import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const { SECURITY_ACTIONS, listSecurityEvents, recordSecurityEvent, securityEventWhere } = await import("./security");

beforeEach(() => db.reset());

describe("recordSecurityEvent", () => {
  it("writes a security-category row with the resource and only the redacted, changed fields", async () => {
    db.on("auditLog.create", {});
    await recordSecurityEvent({
      actorId: 3,
      action: "auth.session_policy_changed",
      resourceType: "auth_config",
      resourceId: "session.idle_minutes",
      before: { "session.idle_minutes": 0, unchanged: "same", client_secret: "old" },
      after: { "session.idle_minutes": 30, unchanged: "same", client_secret: "new" },
      details: { note: ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxIn0", "abcdefghijk"].join("."), reason: "policy" },
    });
    const data = (db.calls[0].args[0] as { data: Record<string, unknown> }).data;
    expect(data).toMatchObject({ userId: 3, action: "auth.session_policy_changed", category: "security", resourceType: "auth_config", resourceId: "session.idle_minutes" });
    expect(JSON.parse(data.beforeState as string)).toEqual({ "session.idle_minutes": 0, client_secret: "[redacted]" });
    expect(JSON.parse(data.afterState as string)).toEqual({ "session.idle_minutes": 30, client_secret: "[redacted]" });
    expect(JSON.parse(data.details as string)).toEqual({ note: "[redacted]", reason: "policy" });
    expect(JSON.stringify(data)).not.toMatch(/"old"|"new"|eyJ/);
  });

  it("uses the transaction client it is given, so the change and its record commit together", async () => {
    const created: unknown[] = [];
    const tx = { auditLog: { create: async (a: unknown) => void created.push(a) } };
    await recordSecurityEvent({ actorId: null, action: "legal.published", resourceType: "legal_version", resourceId: 9 }, tx as never);
    expect(created).toHaveLength(1);
    expect(db.calls).toHaveLength(0);
  });

  it("stores null state columns when nothing changed", async () => {
    db.on("auditLog.create", {});
    await recordSecurityEvent({ actorId: 1, action: "auth.config_changed", resourceType: "auth_config", before: { a: 1 }, after: { a: 1 } });
    const data = (db.calls[0].args[0] as { data: Record<string, unknown> }).data;
    expect(data.beforeState).toBeNull();
    expect(data.afterState).toBeNull();
  });
});

describe("unified security history", () => {
  it("selects new security rows and the legacy auth.* / users.* rows, and nothing else", () => {
    expect(securityEventWhere()).toEqual({
      OR: [{ category: "security" }, { action: { startsWith: "auth." } }, { action: { startsWith: "users." } }],
    });
  });

  it("never reads page-visit analytics", async () => {
    db.on("auditLog.findMany", []);
    await listSecurityEvents();
    expect(db.callKeys()).toEqual(["auditLog.findMany"]);
  });

  it("re-redacts what it reads and marks pre-existing rows as legacy", async () => {
    db.on("auditLog.findMany", [
      { id: 2, userId: 1, action: "auth.provider_enabled", category: "security", resourceType: "auth_config", resourceId: "x", createdAt: new Date("2026-11-01T00:00:00Z"), beforeState: null, afterState: '{"client_secret":"leaked"}', details: null },
      { id: 1, userId: 1, action: "users.password_reset", category: "general", resourceType: null, resourceId: null, createdAt: new Date("2026-10-01T00:00:00Z"), beforeState: null, afterState: null, details: '{"password":"hunter2","fields":["x"]}' },
    ]);
    const [recent, old] = await listSecurityEvents({ limit: 500 });
    expect(recent.after).toEqual({ client_secret: "[redacted]" });
    expect(recent.legacy).toBe(false);
    expect(old.details).toEqual({ password: "[redacted]", fields: ["x"] });
    expect(old.legacy).toBe(true);
    expect((db.calls[0].args[0] as { take: number }).take).toBe(200); // capped
  });

  it("tolerates a corrupt JSON column", async () => {
    db.on("auditLog.findMany", [{ id: 1, userId: null, action: "auth.login", category: "general", resourceType: null, resourceId: null, createdAt: new Date(), beforeState: "{oops", afterState: null, details: null }]);
    expect((await listSecurityEvents())[0].before).toBeNull();
  });
});

describe("action catalog", () => {
  it("has no duplicates", () => {
    expect(new Set(SECURITY_ACTIONS).size).toBe(SECURITY_ACTIONS.length);
  });
});
