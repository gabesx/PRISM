import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testUser } from "@/lib/performance/test-fixtures";

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));
const findUnique = vi.fn();
vi.mock("@/lib/db", () => ({ prisma: { testReport: { findUnique: (...a: unknown[]) => findUnique(...a) } } }));
vi.mock("@/lib/rateLimit", () => ({ hitRateLimit: async () => ({ allowed: true, retryAfterSeconds: 0 }) }));
vi.mock("@/lib/performance/pdf/brand", () => ({ loadPdfBrand: async () => ({ appName: "Acme", logo: null }) }));
const loadDefectData = vi.fn();
vi.mock("@/lib/performance/testReportDefectsLoad", () => ({ loadDefectData: (...a: unknown[]) => loadDefectData(...a) }));

const { GET } = await import("./route");
const call = (qs = "?id=7") => GET(new NextRequest(`http://localhost/api/qa/test-report-completion/pdf${qs}`));

const rowOf = (over: Record<string, unknown> = {}) => ({
  id: 7,
  projectKey: "CSE",
  release: "Checkout Release 2.1",
  year: 2026,
  squad: "Upstream",
  sourceUrl: null,
  inScope: ["A"],
  outOfScope: [],
  testTypes: [],
  effort: [],
  effortNote: null,
  report: { defects: { epics: [{ key: "CSE-100", summary: "Checkout" }], types: "bug" } },
  updatedAt: new Date("2026-02-28T05:00:00Z"),
  ...over,
});

beforeEach(() => {
  findUnique.mockReset();
  loadDefectData.mockReset();
  currentUser.mockResolvedValue(testUser({ id: 2, role: "manager" }));
  findUnique.mockResolvedValue(rowOf());
  loadDefectData.mockResolvedValue({ ok: false, status: 422, message: "none" });
});

describe("GET pdf", () => {
  it("returns the report as a PDF download with a descriptive filename and the page count", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toMatch(/attachment; filename="test-completion-report-cse-checkout-release-2-1-\d{4}-\d{2}-\d{2}\.pdf"/);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(Number(res.headers.get("x-pdf-pages"))).toBeGreaterThanOrEqual(4);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe("%PDF-");
    expect(findUnique).toHaveBeenCalledWith({ where: { id: 7 } });
  });

  it("shows the PDF in the browser tab for the preview, and downloads it otherwise", async () => {
    const preview = await call("?id=7&inline=1");
    expect(preview.headers.get("content-disposition")).toMatch(/^inline; filename="test-completion-report-/);
    expect((await call("?id=7")).headers.get("content-disposition")).toMatch(/^attachment; /);
    expect((await call("?id=7&inline=0")).headers.get("content-disposition")).toMatch(/^attachment; /);
  });

  it("reads the Jira counts live for the saved scope, and says so in a header", async () => {
    const range = { start: "2026-01-01", end: "2026-01-03", clamped: false };
    loadDefectData.mockResolvedValue({
      ok: true,
      data: { scope: "epics", range, types: "bug", typeNames: ["Bug"], totalItems: 0, trend: { points: [], totalOpened: 0, totalClosed: 0, stillOpen: 0, maxOpen: { value: 0, date: "2026-01-01" }, openBySeverity: [] }, epics: [], emptyEpics: [], tickets: [] },
    });
    const res = await call();
    expect(loadDefectData).toHaveBeenCalledWith({ epicKeys: ["CSE-100"], projectKey: "CSE", types: "bug", start: "", end: "" });
    expect(res.headers.get("x-pdf-defects")).toBe("ok");
    expect(res.headers.get("x-download-notice")).toBeNull();
  });

  it("still downloads when the Jira data cannot be read, and tells the user in a notice", async () => {
    loadDefectData.mockRejectedValue(new Error("db down"));
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("x-pdf-defects")).toBe("error");
    expect(res.headers.get("x-download-notice")).toMatch(/Jira defect counts could not be retrieved/);
  });

  it("does not query Jira when the report has no epics and no project key", async () => {
    findUnique.mockResolvedValue(rowOf({ projectKey: "", report: {} }));
    const res = await call();
    expect(res.status).toBe(200);
    expect(loadDefectData).not.toHaveBeenCalled();
    expect(res.headers.get("x-pdf-defects")).toBe("unavailable");
  });

  it("reports characters that could not be drawn in a plain-ASCII notice header", async () => {
    findUnique.mockResolvedValue(rowOf({ report: { deviations: [`hi ${String.fromCodePoint(0x1f600)}`] } }));
    const res = await call();
    const notice = res.headers.get("x-download-notice") ?? "";
    expect(notice).toMatch(/1 character could not be drawn/);
    expect(notice).toContain("U+1F600");
    expect(notice).toMatch(/^[\x20-\x7E]*$/);
  });

  it("answers 404 for an unknown report, 422 for a bad id, and 403 for roles that cannot open the page", async () => {
    findUnique.mockResolvedValue(null);
    expect((await call("?id=99")).status).toBe(404);
    for (const bad of ["", "?id=abc", "?id=0", "?id=1.5"]) expect((await call(bad)).status, bad).toBe(422);
    currentUser.mockResolvedValue(testUser({ id: 3, role: "user", extraPermissions: null }));
    expect((await call()).status).toBe(403);
    currentUser.mockResolvedValue(null);
    expect((await call()).status).toBe(403);
  });
});
