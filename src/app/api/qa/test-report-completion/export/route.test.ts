import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testUser } from "@/lib/performance/test-fixtures";

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));
const query = vi.fn();
const findUnique = vi.fn();
vi.mock("@/lib/db", () => ({ prisma: { testReport: { findUnique: (...args: unknown[]) => findUnique(...args) } } }));
vi.mock("@/lib/performance/testReportQuery", () => ({ queryReportsForExport: (...args: unknown[]) => query(...args) }));
vi.mock("@/lib/rateLimit", () => ({ hitRateLimit: async () => ({ allowed: true, retryAfterSeconds: 0 }) }));

const { GET } = await import("./route");
const call = (qs = "") => GET(new NextRequest(`http://localhost/api/qa/test-report-completion/export${qs}`));
const row = (over: Record<string, unknown> = {}) => ({ id: 1, projectKey: "CSE", release: "Release 1", year: 2026, squad: "Upstream", updatedAt: "2026-02-03T05:00:00.000Z", status: "Approved", releasedOn: "2026-01-20", releaseState: "released", checklistDone: 2, checklistTotal: 4, ...over });

beforeEach(() => {
  query.mockReset();
  findUnique.mockReset();
  currentUser.mockResolvedValue(testUser({ id: 2, role: "manager" }));
});

describe("GET export", () => {
  it("returns the index as a UTF-8 CSV with a BOM, the table's columns and a dated filename", async () => {
    query.mockResolvedValue({ rows: [row(), row({ id: 2, release: "Old", year: null, squad: "", status: "Draft", releasedOn: null, releaseState: "not_released" })], capped: false });
    const res = await call("?squad=Upstream");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toMatch(/attachment; filename="test-completion-reports-\d{4}-\d{2}-\d{2}\.csv"/);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // the UTF-8 byte order mark Excel needs
    const text = new TextDecoder("utf-8", { ignoreBOM: false }).decode(bytes);
    expect(text.split("\r\n")).toEqual([
      "Report title,Project,Squad,Release,Year,Status,Release status,Release date,Last updated",
      "Release 1,CSE,Upstream,1,2026,Approved,Released,2026-01-20,2026-02-03",
      "Old,CSE,,,,Draft,Not released,,2026-02-03",
      "",
    ]);
    expect(query.mock.calls[0][0]).toMatchObject({ squad: "Upstream" });
  });

  it("defuses spreadsheet formulas in typed text and quotes commas", async () => {
    query.mockResolvedValue({ rows: [row({ release: '=HYPERLINK("http://x","go")' }), row({ release: "Phase 1, beta" })], capped: false });
    const text = await (await call()).text();
    expect(text).toContain("\"'=HYPERLINK(");
    expect(text).toContain('"Phase 1, beta"');
  });

  it("exports only the chosen ids when asked, and rejects bad ids before querying", async () => {
    query.mockResolvedValue({ rows: [row()], capped: false });
    await call("?ids=3,5");
    expect(query.mock.calls[0][1]).toEqual([3, 5]);
    query.mockClear();
    for (const bad of ["?ids=a", "?ids=0", "?ids=1.5", `?ids=${Array.from({ length: 501 }, (_, i) => i + 1).join(",")}`]) {
      expect((await call(bad)).status, bad).toBe(422);
    }
    expect(query).not.toHaveBeenCalled();
  });

  it("returns one report in full for ?id=, with a descriptive filename, and 404 for an unknown id", async () => {
    findUnique.mockResolvedValue({
      projectKey: "CSE", release: "Checkout Release 2.1", year: 2026, squad: "Upstream", sourceUrl: null, inScope: ["A"], outOfScope: [],
      testTypes: [], effort: [], effortNote: null, report: {}, updatedAt: new Date("2026-02-28T05:00:00Z"),
    });
    const res = await call("?id=7");
    expect(findUnique).toHaveBeenCalledWith({ where: { id: 7 } });
    expect(res.headers.get("content-disposition")).toMatch(/filename="test-completion-report-cse-checkout-release-2-1-\d{4}-\d{2}-\d{2}\.csv"/);
    expect(await res.text()).toContain("1. Scope");
    expect(query).not.toHaveBeenCalled();
    findUnique.mockResolvedValue(null);
    expect((await call("?id=99")).status).toBe(404);
    expect((await call("?id=abc")).status).toBe(422);
    expect((await call("?id=0")).status).toBe(422);
  });

  it("flags a capped export", async () => {
    query.mockResolvedValue({ rows: [row()], capped: true });
    expect((await call()).headers.get("x-export-capped")).toBe("true");
  });

  it("refuses roles that cannot open the page", async () => {
    currentUser.mockResolvedValue(testUser({ id: 3, role: "user", extraPermissions: null }));
    expect((await call()).status).toBe(403);
    currentUser.mockResolvedValue(null);
    expect((await call()).status).toBe(403);
    expect(query).not.toHaveBeenCalled();
  });
});
