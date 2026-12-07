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
vi.mock("@/lib/performance/config", () => ({
  getPerfConfig: async () => ({ bugIssueTypeNames: ["Bug"], defectIssueTypeNames: ["Defect", "Defect Task"] }),
}));
vi.mock("@/lib/settings", () => ({ getSetting: async () => "https://acme.atlassian.net/" }));
vi.mock("@/lib/rateLimit", () => ({ hitRateLimit: async () => ({ allowed: true, retryAfterSeconds: 0 }) }));

const { GET } = await import("./route");

const call = (query: string) => GET(new NextRequest(`http://localhost/api/qa/test-report-completion/defect-trend?${query}`));
const row = (over: Record<string, unknown> = {}) => ({
  createdDate: new Date("2026-01-01T05:00:00Z"),
  resolutionDate: null,
  severity: "Major",
  typeName: "Bug",
  epicKey: "ABC-1",
  epicLabel: "Checkout",
  issueKey: "BUG-1",
  summary: "Cart total wrong",
  status: "Open",
  ...over,
});

beforeEach(() => {
  queryRaw.mockReset();
  currentUser.mockResolvedValue(testUser({ id: 2, role: "manager" }));
});

describe("GET defect-trend", () => {
  it("builds the trend and the per-epic table for the chosen epics, counting bugs and defects separately", async () => {
    queryRaw.mockResolvedValue([
      row({ resolutionDate: new Date("2026-01-02T05:00:00Z") }),
      row({ typeName: "Defect Task", createdDate: new Date("2026-01-02T05:00:00Z") }),
      row({ typeName: "Defect Task", epicKey: "ABC-2", epicLabel: null }),
    ]);
    const res = await call("epics=abc-1,ABC-2,ABC-3&start=2026-01-01&end=2026-01-03");
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.scope).toBe("epics");
    expect(json.typeNames).toEqual(["Bug", "Defect", "Defect Task"]);
    expect(json.trend).toMatchObject({ totalOpened: 3, totalClosed: 1, stillOpen: 2 });
    expect(json.epics[0]).toMatchObject({ key: "ABC-1", bugs: 1, defects: 1, total: 2, closed: 1, open: 1 });
    expect(json.epics[1]).toMatchObject({ key: "ABC-2", defects: 1 });
    expect(json.severities).toEqual([{ severity: "Major", open: 2, closed: 1, total: 3, pct: 100 }]);
    expect(json.emptyEpics).toEqual(["ABC-3"]);
  });

  it("returns the tickets behind each epic and the Jira site to link to, only when it is a real Atlassian site", async () => {
    queryRaw.mockResolvedValue([
      row({ issueKey: "BUG-1", resolutionDate: new Date("2026-01-02T05:00:00Z") }),
      row({ issueKey: "BUG-2", typeName: "Defect Task", summary: "Refund fails" }),
    ]);
    const json = await (await call("epics=ABC-1&start=2026-01-01&end=2026-01-03")).json();
    expect(json.jiraBaseUrl).toBe("https://acme.atlassian.net");
    expect(json.tickets.map((t: { key: string }) => t.key)).toEqual(["BUG-2", "BUG-1"]);
    expect(json.tickets[0]).toMatchObject({ kind: "defect", summary: "Refund fails", status: "Open", severity: "Major", closed: false, epicKey: "ABC-1" });
    expect(json.tickets[1].closed).toBe(true);
  });

  it("limits the item types to bugs or to defects", async () => {
    queryRaw.mockResolvedValue([]);
    expect((await (await call("epics=ABC-1&types=bug")).json()).typeNames).toEqual(["Bug"]);
    expect((await (await call("epics=ABC-1&types=defect")).json()).typeNames).toEqual(["Defect", "Defect Task"]);
  });

  it("falls back to the whole project when no epic is chosen", async () => {
    queryRaw.mockResolvedValue([row({ epicKey: null, epicLabel: null })]);
    const json = await (await call("project_key=abc&start=2026-01-01&end=2026-01-03")).json();
    expect(json.scope).toBe("project");
    expect(json.epics[0]).toMatchObject({ noEpic: true, label: "No epic", total: 1 });
  });

  it("fills a blank range from the earliest item to today", async () => {
    queryRaw.mockResolvedValue([row()]);
    const json = await (await call("epics=ABC-1")).json();
    expect(json.range.start).toBe("2026-01-01");
    expect(json.range.clamped).toBe(false);
    expect(json.trend.points.length).toBeGreaterThan(30);
  });

  it("refuses roles that cannot open the page", async () => {
    currentUser.mockResolvedValue(testUser({ id: 3, role: "user", extraPermissions: null }));
    expect((await call("epics=ABC-1")).status).toBe(403);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("validates scope, types and dates before querying", async () => {
    expect((await call("start=2026-01-01&end=2026-01-03")).status).toBe(422);
    expect((await call("epics=not-a-key")).status).toBe(422);
    expect((await call("epics=ABC-1&types=all")).status).toBe(422);
    expect((await call("epics=ABC-1&start=2026-01-05&end=2026-01-03")).status).toBe(422);
    expect((await call("epics=ABC-1&start=nope")).status).toBe(422);
    const tooMany = Array.from({ length: 31 }, (_, i) => `ABC-${i + 1}`).join(",");
    expect((await call(`epics=${tooMany}`)).status).toBe(422);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("rejects a start further back than the maximum span", async () => {
    queryRaw.mockResolvedValue([]);
    expect((await call("epics=ABC-1&start=2024-01-01&end=2026-01-01")).status).toBe(422);
  });
});
