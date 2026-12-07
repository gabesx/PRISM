import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testUser } from "@/lib/performance/test-fixtures";

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const db = { create: vi.fn(), updateMany: vi.fn() };
vi.mock("@/lib/db", () => {
  const client = { testReport: db };
  return { prisma: client, syncDb: () => client };
});

const { PUT } = await import("./route");

const body = { projectKey: " abc ", release: " R1 ", sourceUrl: "", inScope: ["A"], outOfScope: [] };
const call = (payload: unknown) =>
  PUT(
    new NextRequest("http://localhost/api/qa/test-report-completion/scope", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    })
  );

beforeEach(() => {
  Object.values(db).forEach((fn) => fn.mockReset());
  currentUser.mockResolvedValue(testUser({ id: 2, role: "manager" }));
});

describe("PUT scope", () => {
  it("creates a document when there is no id", async () => {
    db.create.mockResolvedValue({ id: 9 });
    const res = await call(body);
    expect(await res.json()).toEqual({ success: true, id: 9, projectKey: "ABC", release: "R1", year: null, squad: "" });
    expect(db.create).toHaveBeenCalledWith({
      data: { projectKey: "ABC", release: "R1", year: null, squad: "", sourceUrl: null, inScope: ["A"], outOfScope: [] },
    });
  });

  it("updates the document with that id and never creates", async () => {
    db.updateMany.mockResolvedValue({ count: 1 });
    expect((await call({ ...body, id: 9 })).status).toBe(200);
    expect(db.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 9 } }));
    expect(db.create).not.toHaveBeenCalled();
  });

  it("lets a legacy document with an empty project key get one when it is saved", async () => {
    db.updateMany.mockResolvedValue({ count: 1 });
    const res = await call({ ...body, id: 3, projectKey: "web" });
    expect(await res.json()).toEqual({ success: true, id: 3, projectKey: "WEB", release: "R1", year: null, squad: "" });
    expect(db.updateMany).toHaveBeenCalledWith({
      where: { id: 3 },
      data: expect.objectContaining({ projectKey: "WEB" }),
    });
  });

  it("validates a project key typed next to a Confluence link the same way", async () => {
    const confluence = { ...body, sourceUrl: "https://acme.atlassian.net/wiki/spaces/ENG/pages/123/PRD" };
    db.create.mockResolvedValue({ id: 5 });
    expect((await call({ ...confluence, projectKey: "eng" })).status).toBe(200);
    expect(db.create).toHaveBeenCalledWith({ data: expect.objectContaining({ projectKey: "ENG" }) });
    for (const projectKey of ["", "e", "1ENG", "E NG"]) {
      expect((await call({ ...confluence, projectKey })).status, projectKey).toBe(422);
    }
  });

  it("answers 422 for an unknown id and for a duplicate project and release", async () => {
    db.updateMany.mockResolvedValue({ count: 0 });
    expect((await call({ ...body, id: 404 })).status).toBe(422);
    db.create.mockRejectedValue({ code: "P2002" });
    const res = await call(body);
    expect(res.status).toBe(422);
    expect((await res.json()).message).toBe("A document for ABC / R1 already exists.");
  });

  it("rejects a missing or malformed project key before touching the database", async () => {
    expect((await call({ ...body, projectKey: "" })).status).toBe(422);
    expect((await call({ ...body, projectKey: "a b" })).status).toBe(422);
    expect(db.create).not.toHaveBeenCalled();
  });

  it("saves the year and squad, trimmed, and returns them", async () => {
    db.create.mockResolvedValue({ id: 11 });
    const res = await call({ ...body, year: 2026, squad: "  Upstream " });
    expect(await res.json()).toMatchObject({ success: true, year: 2026, squad: "Upstream" });
    expect(db.create).toHaveBeenCalledWith({ data: expect.objectContaining({ year: 2026, squad: "Upstream" }) });
    db.create.mockResolvedValue({ id: 12 });
    await call({ ...body, year: "2025" });
    expect(db.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({ year: 2025 }) });
  });

  it("rejects a bad year or an over-long squad before touching the database", async () => {
    for (const year of [1999, 2101, 2026.5, "26", "abc"]) expect((await call({ ...body, year })).status, String(year)).toBe(422);
    expect((await call({ ...body, squad: "x".repeat(81) })).status).toBe(422);
    expect((await call({ ...body, squad: 5 })).status).toBe(422);
    expect(db.create).not.toHaveBeenCalled();
  });
});
