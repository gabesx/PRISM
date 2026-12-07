import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testUser } from "@/lib/performance/test-fixtures";
import type { BugRow } from "@/lib/performance/testReportDefects";

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));
const findUnique = vi.fn();
vi.mock("@/lib/db", () => ({ prisma: { testReport: { findUnique: (...a: unknown[]) => findUnique(...a) } } }));
vi.mock("@/lib/rateLimit", () => ({ hitRateLimit: async () => ({ allowed: true, retryAfterSeconds: 0 }) }));
const loadBugRows = vi.fn();
vi.mock("@/lib/performance/testReportDefectsLoad", () => ({ loadBugRows: (...a: unknown[]) => loadBugRows(...a) }));

const { GET } = await import("./route");
const call = (qs: string) => GET(new NextRequest(`http://localhost/api/qa/test-report-completion/defect-issues?${qs}`));

const bug = (key: string, created: string, resolved: string | null, kind: BugRow["kind"], epicKey: string | null, severity: string | null): BugRow => ({
  key, summary: `${key} summary`, status: resolved ? "Done" : "Open", created, resolved, kind, epicKey, epicLabel: epicKey ? "Epic" : null, severity,
});
const bugs = [
  bug("A-1", "2026-01-01", "2026-01-05", "bug", "CSE-83", "Critical"),
  bug("A-2", "2026-01-02", null, "defect", "CSE-83", "Critical"),
  bug("B-1", "2026-01-03", null, "defect", "CSE-84", "Major"),
  bug("C-1", "2026-01-04", null, "bug", null, null),
];

beforeEach(() => {
  findUnique.mockReset();
  loadBugRows.mockReset();
  currentUser.mockResolvedValue(testUser({ id: 2, role: "manager" }));
  findUnique.mockResolvedValue({ projectKey: "CSE", report: { defects: { epics: [{ key: "CSE-83", summary: "x" }], types: "both", start: "2026-01-01", end: "2026-02-01" } } });
  loadBugRows.mockResolvedValue({ ok: true, bugs, typeNames: ["Bug"], totalItems: bugs.length });
});

describe("GET defect-issues", () => {
  it("returns the issues behind a number, taking the scope from the saved report", async () => {
    const res = await call("id=7&metric=open&epic=CSE-83");
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(loadBugRows).toHaveBeenCalledWith({ epicKeys: ["CSE-83"], projectKey: "CSE", types: "both" });
    expect(json.total).toBe(1);
    expect(json.issues.map((i: { key: string }) => i.key)).toEqual(["A-2"]);
    expect(json.issues[0]).toMatchObject({ kind: "defect", severity: "Critical", status: "Open", epicKey: "CSE-83" });
    expect(json.asOf).toBe("2026-02-01");
  });

  it("filters by severity, and by items with no epic", async () => {
    expect((await (await call("id=7&metric=total&severity=Critical")).json()).total).toBe(2);
    expect((await (await call("id=7&metric=total&severity=No%20severity")).json()).total).toBe(1);
    expect((await (await call("id=7&metric=total&epic=__no_epic__")).json()).issues.map((i: { key: string }) => i.key)).toEqual(["C-1"]);
  });

  it("caps the list and says so", async () => {
    const many = Array.from({ length: 600 }, (_, i) => bug(`M-${i}`, "2026-01-01", null, "bug", "CSE-83", "Major"));
    loadBugRows.mockResolvedValue({ ok: true, bugs: many, typeNames: ["Bug"], totalItems: 600 });
    const json = await (await call("id=7&metric=total")).json();
    expect(json).toMatchObject({ total: 600, capped: true });
    expect(json.issues).toHaveLength(500);
  });

  it("validates the request before reading anything", async () => {
    for (const qs of ["id=abc&metric=open", "id=0&metric=open", "id=7&metric=everything", "id=7", "id=7&metric=open&epic=not-a-key", "id=7&metric=open&severity=", `id=7&metric=open&severity=${"x".repeat(61)}`]) {
      expect((await call(qs)).status, qs).toBe(422);
    }
    expect(findUnique).not.toHaveBeenCalled();
    expect(loadBugRows).not.toHaveBeenCalled();
  });

  it("answers 404 for a missing report, 422 when it has no scope, passes a Jira load failure through, and 403 for other roles", async () => {
    findUnique.mockResolvedValueOnce(null);
    expect((await call("id=9&metric=open")).status).toBe(404);
    findUnique.mockResolvedValueOnce({ projectKey: "", report: {} });
    expect((await call("id=7&metric=open")).status).toBe(422);
    loadBugRows.mockResolvedValueOnce({ ok: false, status: 413, message: "Too many." });
    expect((await call("id=7&metric=open")).status).toBe(413);
    currentUser.mockResolvedValue(testUser({ id: 3, role: "user", extraPermissions: null }));
    expect((await call("id=7&metric=open")).status).toBe(403);
    currentUser.mockResolvedValue(null);
    expect((await call("id=7&metric=open")).status).toBe(403);
  });
});
