import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testUser } from "@/lib/performance/test-fixtures";

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const db = { updateMany: vi.fn(), create: vi.fn(), upsert: vi.fn() };
vi.mock("@/lib/db", () => {
  const client = { testReport: db };
  return { prisma: client, syncDb: () => client };
});

const { PUT } = await import("./route");

const report = {
  testLead: " Dewi ",
  deviations: ["Usability overran"],
  progress: { points: [{ date: "2026-01-02", planned: 5, run: 3 }] },
  signoffs: [{ name: "Budi", role: "PO", decision: "Approved", date: "2026-02-01" }],
};
const call = (payload: unknown) =>
  PUT(
    new NextRequest("http://localhost/api/qa/test-report-completion/report", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    })
  );

beforeEach(() => {
  Object.values(db).forEach((fn) => fn.mockReset());
  currentUser.mockResolvedValue(testUser({ id: 2, role: "manager" }));
});

describe("PUT report", () => {
  it("saves the validated report on the existing document only", async () => {
    db.updateMany.mockResolvedValue({ count: 1 });
    const res = await call({ id: 7, report });
    expect(res.status).toBe(200);
    const saved = db.updateMany.mock.calls[0][0];
    expect(saved.where).toEqual({ id: 7 });
    expect(saved.data.report.testLead).toBe("Dewi");
    expect(db.create).not.toHaveBeenCalled();
    expect(db.upsert).not.toHaveBeenCalled();
  });

  it("refuses roles that cannot open the page", async () => {
    currentUser.mockResolvedValue(testUser({ id: 3, role: "user", extraPermissions: null }));
    expect((await call({ id: 7, report })).status).toBe(403);
    currentUser.mockResolvedValue(null);
    expect((await call({ id: 7, report })).status).toBe(403);
    expect(db.updateMany).not.toHaveBeenCalled();
  });

  it("tells the user to save Scope first without an id or when the document is gone", async () => {
    expect((await call({ report })).status).toBe(422);
    db.updateMany.mockResolvedValue({ count: 0 });
    const res = await call({ id: 7, report });
    expect(res.status).toBe(422);
    expect((await res.json()).message).toBe("Document not found. Save Scope first.");
  });

  it("rejects an invalid report before touching the database", async () => {
    const res = await call({ id: 7, report: { ...report, reportDate: "tomorrow" } });
    expect(res.status).toBe(422);
    expect(db.updateMany).not.toHaveBeenCalled();
    expect((await call({ id: 7, report: "x" })).status).toBe(422);
  });
});
