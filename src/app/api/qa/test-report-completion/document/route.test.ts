import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testUser } from "@/lib/performance/test-fixtures";

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));
vi.mock("@/lib/rateLimit", () => ({ hitRateLimit: async () => ({ allowed: true, retryAfterSeconds: 0 }) }));

const tx = { testReport: { findUnique: vi.fn(), delete: vi.fn() }, auditLog: { create: vi.fn() } };
const transaction = vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx));
vi.mock("@/lib/db", () => ({ prisma: { $transaction: (fn: (t: typeof tx) => unknown) => transaction(fn) } }));

const { DELETE } = await import("./route");
const call = (payload: unknown) =>
  DELETE(new NextRequest("http://localhost/api/qa/test-report-completion/document", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }));

const row = { id: 7, projectKey: "CSE", release: "Checkout Release 2.1", year: 2026, squad: "Upstream", report: { testLead: "Dewi" }, inScope: ["A"] };

beforeEach(() => {
  tx.testReport.findUnique.mockReset();
  tx.testReport.delete.mockReset();
  tx.auditLog.create.mockReset();
  transaction.mockClear();
  tx.testReport.findUnique.mockResolvedValue(row);
  currentUser.mockResolvedValue(testUser({ id: 2, role: "manager" }));
});

describe("DELETE document", () => {
  it("deletes the report when the release name is typed exactly, and records a full snapshot in the audit log", async () => {
    const res = await call({ id: 7, confirm: "  Checkout Release 2.1 " });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, release: "Checkout Release 2.1" });
    expect(tx.testReport.delete).toHaveBeenCalledWith({ where: { id: 7 } });
    const audit = tx.auditLog.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({ userId: 2, action: "test_report.deleted", resourceType: "test_report", resourceId: "7" });
    expect(JSON.parse(audit.details)).toEqual({ id: 7, projectKey: "CSE", release: "Checkout Release 2.1", year: 2026, squad: "Upstream" });
    expect(JSON.parse(audit.beforeState)).toEqual(row); // everything needed to restore it by hand
  });

  it("writes the audit entry before deleting, inside one transaction", async () => {
    const order: string[] = [];
    tx.auditLog.create.mockImplementation(async () => order.push("audit"));
    tx.testReport.delete.mockImplementation(async () => order.push("delete"));
    await call({ id: 7, confirm: "Checkout Release 2.1" });
    expect(order).toEqual(["audit", "delete"]);
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it("refuses a wrong or missing name and deletes nothing", async () => {
    for (const confirm of ["checkout release 2.1", "Checkout Release", "", undefined, 5]) {
      const res = await call({ id: 7, confirm });
      expect(res.status, String(confirm)).toBe(422);
    }
    expect(tx.testReport.delete).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("answers 404 when the report is already gone, and 422 for a bad id without opening a transaction", async () => {
    tx.testReport.findUnique.mockResolvedValue(null);
    expect((await call({ id: 9, confirm: "x" })).status).toBe(404);
    transaction.mockClear();
    for (const id of ["7", 0, -1, 1.5, null]) expect((await call({ id, confirm: "x" })).status, String(id)).toBe(422);
    expect(transaction).not.toHaveBeenCalled();
  });

  it("is open to every role that can use the app and still needs the typed name; a User without performance access is refused", async () => {
    for (const role of ["admin", "manager", "supervisor"]) {
      currentUser.mockResolvedValue(testUser({ id: 8, role }));
      expect((await call({ id: 7, confirm: "Checkout Release 2.1" })).status, role).toBe(200);
    }
    currentUser.mockResolvedValue(testUser({ id: 8, role: "user", extraPermissions: JSON.stringify(["access_performance"]) }));
    expect((await call({ id: 7, confirm: "wrong" })).status).toBe(422);
    currentUser.mockResolvedValue(testUser({ id: 8, role: "user", extraPermissions: null }));
    expect((await call({ id: 7, confirm: "Checkout Release 2.1" })).status).toBe(403);
    expect(tx.testReport.delete).toHaveBeenCalledTimes(3);
  });

  it("refuses roles that cannot open the page", async () => {
    currentUser.mockResolvedValue(testUser({ id: 3, role: "user", extraPermissions: null }));
    expect((await call({ id: 7, confirm: "Checkout Release 2.1" })).status).toBe(403);
    currentUser.mockResolvedValue(null);
    expect((await call({ id: 7, confirm: "Checkout Release 2.1" })).status).toBe(403);
    expect(transaction).not.toHaveBeenCalled();
  });
});
