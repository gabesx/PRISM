import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testUser } from "@/lib/performance/test-fixtures";

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const queryRaw = vi.fn();
vi.mock("@/lib/db", () => {
  const client = { $queryRaw: queryRaw };
  return { prisma: client, syncDb: () => client };
});
vi.mock("@/lib/rateLimit", () => ({ hitRateLimit: async () => ({ allowed: true, retryAfterSeconds: 0 }) }));

const { GET } = await import("./route");

const call = (query: string) => GET(new NextRequest(`http://localhost/api/qa/test-report-completion/epics?${query}`));

beforeEach(() => {
  queryRaw.mockReset();
  currentUser.mockResolvedValue(testUser({ id: 2, role: "manager" }));
});

describe("GET epics", () => {
  it("returns matching epics with their child counts", async () => {
    queryRaw.mockResolvedValue([{ key: "ABC-1", summary: "Checkout", children: 12 }, { key: "ABC-2", summary: null, children: 3 }]);
    const res = await call("q=check");
    expect(res.status).toBe(200);
    expect((await res.json()).epics).toEqual([
      { key: "ABC-1", summary: "Checkout", children: 12 },
      { key: "ABC-2", summary: "", children: 3 },
    ]);
  });

  it("escapes LIKE wildcards so a search for % or _ is literal", async () => {
    queryRaw.mockResolvedValue([]);
    await call(`q=${encodeURIComponent("50%_off")}`);
    const values = queryRaw.mock.calls[0].slice(1);
    expect(values).toContain("%50\\%\\_off%");
  });

  it("needs a query of a sensible length", async () => {
    expect((await call("q=a")).status).toBe(422);
    expect((await call("")).status).toBe(422);
    expect((await call(`q=${"x".repeat(81)}`)).status).toBe(422);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("refuses roles that cannot open the page", async () => {
    currentUser.mockResolvedValue(testUser({ id: 3, role: "user", extraPermissions: null }));
    expect((await call("q=check")).status).toBe(403);
    expect(queryRaw).not.toHaveBeenCalled();
  });
});
