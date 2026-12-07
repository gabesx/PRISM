import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testUser } from "@/lib/performance/test-fixtures";

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));
const updateMany = vi.fn();
vi.mock("@/lib/db", () => ({ prisma: { testReport: { updateMany: (...a: unknown[]) => updateMany(...a) } } }));

const { PUT } = await import("./route");
const call = (payload: unknown) =>
  PUT(new NextRequest("http://localhost/api/qa/test-report-completion/release", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }));

const body = { id: 7, releasedOn: "2026-11-01", checklist: [{ label: " Deployed ", done: true }, { label: "Notified", done: false }] };

beforeEach(() => {
  updateMany.mockReset();
  updateMany.mockResolvedValue({ count: 1 });
  currentUser.mockResolvedValue(testUser({ id: 2, role: "manager" }));
});

describe("PUT release", () => {
  it("saves the date and the checklist, and only those two columns", async () => {
    const res = await call(body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, releasedOn: "2026-11-01", checklist: [{ label: "Deployed", done: true }, { label: "Notified", done: false }] });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { releasedOn: new Date("2026-11-01T00:00:00Z"), releaseChecklist: [{ label: "Deployed", done: true }, { label: "Notified", done: false }] },
    });
    expect(Object.keys(updateMany.mock.calls[0][0].data).sort()).toEqual(["releaseChecklist", "releasedOn"]);
  });

  it("clears the date when none is sent", async () => {
    await call({ ...body, releasedOn: "" });
    expect(updateMany.mock.calls[0][0].data.releasedOn).toBeNull();
    await call({ ...body, releasedOn: null });
    expect(updateMany.mock.calls[1][0].data.releasedOn).toBeNull();
  });

  it("rejects a bad date, a bad checklist and a bad id before touching the database", async () => {
    expect((await call({ ...body, releasedOn: "2026-02-30" })).status).toBe(422);
    expect((await call({ ...body, checklist: [{ label: "", done: true }] })).status).toBe(422);
    expect((await call({ ...body, checklist: "x" })).status).toBe(422);
    expect((await call({ ...body, id: "7" })).status).toBe(422);
    expect((await call({ ...body, id: 0 })).status).toBe(422);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("is open to every role that can use the app (Admin, Manager, Supervisor, User), and refused to a User without performance access", async () => {
    for (const role of ["admin", "manager", "supervisor"]) {
      currentUser.mockResolvedValue(testUser({ id: 8, role }));
      expect((await call(body)).status, role).toBe(200);
    }
    currentUser.mockResolvedValue(testUser({ id: 8, role: "user", extraPermissions: JSON.stringify(["access_performance"]) }));
    expect((await call(body)).status).toBe(200);
    currentUser.mockResolvedValue(testUser({ id: 8, role: "user", extraPermissions: null }));
    expect((await call(body)).status).toBe(403);
    expect(updateMany).toHaveBeenCalledTimes(4);
  });

  it("answers 404 for a report that is gone, and 403 for roles that cannot open the page", async () => {
    updateMany.mockResolvedValue({ count: 0 });
    expect((await call(body)).status).toBe(404);
    currentUser.mockResolvedValue(testUser({ id: 3, role: "user", extraPermissions: null }));
    expect((await call(body)).status).toBe(403);
    currentUser.mockResolvedValue(null);
    expect((await call(body)).status).toBe(403);
  });
});
