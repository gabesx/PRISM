import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testCfg, testUser } from "@/lib/performance/test-fixtures";

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));
vi.mock("@/lib/performance/config", () => ({ getPerfConfig: async () => testCfg({ bugIssueTypeNames: ["Bug"], defectIssueTypeNames: ["Defect"] }) }));
const loadTrackerDescription = vi.fn();
vi.mock("@/lib/performance/qaTrackerData", () => ({ loadTrackerDescription: (...a: unknown[]) => loadTrackerDescription(...a) }));

const { GET } = await import("./route");
const call = (key: string) => GET(new NextRequest(`http://localhost/api/qa/tracker/${key}/description`), { params: Promise.resolve({ key }) });

beforeEach(() => {
  currentUser.mockReset().mockResolvedValue(testUser({ role: "admin" }));
  loadTrackerDescription.mockReset();
});

describe("GET /api/qa/tracker/[key]/description", () => {
  it("rejects anonymous callers", async () => {
    currentUser.mockResolvedValue(null);
    expect((await call("CHK-1")).status).toBe(403);
    expect(loadTrackerDescription).not.toHaveBeenCalled();
  });

  it("rejects malformed keys before touching the database", async () => {
    for (const key of ["x", "CHK-1; drop", "1-2", "CHK-"]) expect((await call(key)).status).toBe(400);
    expect(loadTrackerDescription).not.toHaveBeenCalled();
  });

  it("404s an issue outside the tracker scope", async () => {
    loadTrackerDescription.mockResolvedValue(null);
    expect((await call("CHK-1")).status).toBe(404);
    expect(loadTrackerDescription).toHaveBeenCalledWith("CHK-1", ["Bug"], ["Defect"]);
  });

  it("returns the full text, uncached", async () => {
    loadTrackerDescription.mockResolvedValue({ state: "synced", description: "Line 1\nLine 2" });
    const res = await call("chk-1");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await res.json()).toEqual({ success: true, key: "CHK-1", state: "synced", description: "Line 1\nLine 2" });
  });
});
