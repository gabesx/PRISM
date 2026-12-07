import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testCfg, testJiraUser, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";
import { createPrismaMock } from "@/test/harness";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));
vi.mock("@/lib/settings", () => ({ getSetting: async () => undefined, setSetting: async () => undefined }));
let actorContext: ActorContext;
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));
vi.mock("@/lib/performance/visibility", () => ({ isSelfJiraUser: async () => false }));
const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const { GET } = await import("./route");
const call = (qs: string) => GET(new NextRequest(`http://localhost/api/performance/workload-analysis/previous-rows?${qs}`));

beforeEach(() => {
  db.reset();
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ role: "manager" }));
  actorContext = { cfg: testCfg(), jiraUsers: [testJiraUser({ id: 1, name: "Alice" }), testJiraUser({ id: 2, name: "Bob" })], roster: {} as ActorContext["roster"], visibleIds: [1] };
  db.on("workloadAnalysisRow.findMany", [
    { sectionId: "daily", position: 0, text: "Standup", hour: 0.25, remark: "Weekdays", source: "calendar" },
    { sectionId: "weekly", position: 0, text: "Planning", hour: 1, remark: "", source: "manual" },
  ]);
});

describe("GET /api/performance/workload-analysis/previous-rows", () => {
  it("returns last year's rows as typed rows, and asks the database for year - 1 only", async () => {
    const body = await (await call("person=1&year=2026")).json();
    expect(body.fromYear).toBe(2025);
    expect(body.count).toBe(2);
    expect(body.sections.daily).toEqual([{ text: "Standup", hour: 0.25, remark: "Weekdays", source: "manual" }]);
    const lookup = db.calls.find((c) => c.key === "workloadAnalysisRow.findMany")!.args[0] as { where: unknown };
    expect(lookup.where).toEqual({ jiraUserId: 1, year: 2025 });
  });

  it("reports an empty previous year as zero rows", async () => {
    db.on("workloadAnalysisRow.findMany", []);
    const body = await (await call("person=1&year=2026")).json();
    expect(body).toMatchObject({ success: true, count: 0, sections: {} });
  });

  it("403s without access, 404s out of scope, 422s a bad year", async () => {
    currentUser.mockResolvedValue(testUser({ role: "user" }));
    expect((await call("person=1&year=2026")).status).toBe(403);
    currentUser.mockResolvedValue(testUser({ role: "manager" }));
    expect((await call("person=2&year=2026")).status).toBe(404);
    expect((await call("person=1&year=1999")).status).toBe(422);
    expect((await call("person=1&year=abc")).status).toBe(422);
  });
});
