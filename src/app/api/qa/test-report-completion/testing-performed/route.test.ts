import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testUser } from "@/lib/performance/test-fixtures";

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const db = {
  updateMany: vi.fn(),
  create: vi.fn(),
  upsert: vi.fn(),
};
vi.mock("@/lib/db", () => {
  const client = { testReport: db };
  return { prisma: client, syncDb: () => client };
});

const { PUT } = await import("./route");

const body = {
  id: 7,
  testTypes: [{ name: "Smoke", description: "", environment: "", status: "Completed" }],
  effort: [{ activity: "Testing", planned: 1, actual: 1.5 }],
  effortNote: "  estimates ",
};
const call = (payload: unknown) =>
  PUT(
    new NextRequest("http://localhost/api/qa/test-report-completion/testing-performed", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    })
  );

beforeEach(() => {
  Object.values(db).forEach((fn) => fn.mockReset());
  currentUser.mockResolvedValue(testUser({ id: 2, role: "manager" }));
});

describe("PUT testing-performed", () => {
  it("updates the existing report and nothing else", async () => {
    db.updateMany.mockResolvedValue({ count: 1 });
    const res = await call(body);
    expect(res.status).toBe(200);
    expect(db.updateMany).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { testTypes: body.testTypes, effort: body.effort, effortNote: "estimates" },
    });
  });

  it("tells the manager to save Scope first, and never creates a document", async () => {
    db.updateMany.mockResolvedValue({ count: 0 });
    const res = await call(body);
    expect(res.status).toBe(422);
    expect((await res.json()).message).toBe("Document not found. Save Scope first.");
    expect(db.create).not.toHaveBeenCalled();
    expect(db.upsert).not.toHaveBeenCalled();
  });

  it("rejects invalid tables before touching the database", async () => {
    const res = await call({ ...body, effort: [{ activity: "Testing", planned: -1, actual: 0 }] });
    expect(res.status).toBe(422);
    expect(db.updateMany).not.toHaveBeenCalled();
  });
});
