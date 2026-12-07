import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testCfg, testJiraUser, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";
import { createPrismaMock } from "@/test/harness";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));

const store = {
  getCalendarStatus: vi.fn(),
  saveCalendarUrl: vi.fn(),
  deleteCalendar: vi.fn(),
};
vi.mock("@/lib/performance/calendarStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/calendarStore")>()),
  getCalendarStatus: (...a: unknown[]) => store.getCalendarStatus(...a),
  saveCalendarUrl: (...a: unknown[]) => store.saveCalendarUrl(...a),
  deleteCalendar: (...a: unknown[]) => store.deleteCalendar(...a),
}));

let actorContext: ActorContext;
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));
const isSelfJiraUser = vi.fn();
vi.mock("@/lib/performance/visibility", () => ({ isSelfJiraUser: (...a: unknown[]) => isSelfJiraUser(...a) }));
const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const { GET, PUT, DELETE } = await import("./route");

const GOOD = "https://calendar.google.com/calendar/ical/a%40b.id/private-abc123/basic.ics";
const status = { available: true, connected: true, lastFetchedAt: null, lastError: null };
const url = (q = "") => `http://localhost/api/performance/workload-analysis/calendar${q}`;
const put = (body: unknown) => PUT(new NextRequest(url(), { method: "PUT", body: JSON.stringify(body) }));

beforeEach(() => {
  db.reset();
  db.on("auditLog.create", {});
  Object.values(store).forEach((f) => f.mockReset());
  store.getCalendarStatus.mockResolvedValue(status);
  isSelfJiraUser.mockReset();
  isSelfJiraUser.mockResolvedValue(false);
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ role: "admin" }));
  actorContext = {
    cfg: testCfg(),
    jiraUsers: [testJiraUser({ id: 1, name: "Aziz" }), testJiraUser({ id: 2, name: "Bob" })],
    roster: {} as ActorContext["roster"],
    visibleIds: [1],
  };
});

describe("calendar status", () => {
  it("returns status only, for anyone who may open the person", async () => {
    currentUser.mockResolvedValue(testUser({ role: "manager" }));
    const body = await (await GET(new NextRequest(url("?person=1")))).json();
    expect(body.calendar).toEqual(status);
    expect(JSON.stringify(body)).not.toContain("private-");
  });

  it("404s outside the viewer's scope and 403s without engineering access", async () => {
    expect((await GET(new NextRequest(url("?person=2")))).status).toBe(404);
    currentUser.mockResolvedValue(testUser({ role: "user" }));
    expect((await GET(new NextRequest(url("?person=1")))).status).toBe(403);
  });
});

describe("saving and removing the address (admin only)", () => {
  it("saves a valid address, audits without it, and never echoes it back", async () => {
    const res = await put({ person: 1, url: ` ${GOOD} ` });
    expect(res.status).toBe(200);
    expect(store.saveCalendarUrl).toHaveBeenCalledWith(1, GOOD);
    expect(JSON.stringify(await res.json())).not.toContain("private-");
    const audit = db.callKeys();
    expect(audit).toContain("auditLog.create");
  });

  it("rejects anything that isn't Google's secret iCal shape", async () => {
    for (const bad of ["https://evil.example/x", "http://calendar.google.com/calendar/ical/a/private-x/basic.ics", "", 5]) {
      expect((await put({ person: 1, url: bad })).status).toBe(422);
    }
    expect(store.saveCalendarUrl).not.toHaveBeenCalled();
  });

  it("is admin-only: a manager can neither set nor remove it", async () => {
    currentUser.mockResolvedValue(testUser({ role: "manager" }));
    expect((await put({ person: 1, url: GOOD })).status).toBe(403);
    expect((await DELETE(new NextRequest(url("?person=1"), { method: "DELETE" }))).status).toBe(403);
    expect(store.saveCalendarUrl).not.toHaveBeenCalled();
    expect(store.deleteCalendar).not.toHaveBeenCalled();
  });

  it("removes the address for an admin", async () => {
    expect((await DELETE(new NextRequest(url("?person=1"), { method: "DELETE" }))).status).toBe(200);
    expect(store.deleteCalendar).toHaveBeenCalledWith(1);
  });

  it("503s when it cannot be stored", async () => {
    store.saveCalendarUrl.mockRejectedValue(new Error("no key"));
    expect((await put({ person: 1, url: GOOD })).status).toBe(503);
  });
});
