import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testCfg, testJiraUser, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";

vi.mock("@/lib/db", () => ({ prisma: {} }));

const fetchCalendarText = vi.fn();
vi.mock("@/lib/performance/calendarStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/calendarStore")>()),
  fetchCalendarText: (...a: unknown[]) => fetchCalendarText(...a),
}));
let actorContext: ActorContext;
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));
vi.mock("@/lib/performance/visibility", () => ({ isSelfJiraUser: async () => false }));
const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const { POST } = await import("./route");
const { CalendarFetchError } = await import("@/lib/performance/calendarStore");

const post = (body: unknown) =>
  POST(new NextRequest("http://localhost/api/performance/workload-analysis/calendar/import", { method: "POST", body: JSON.stringify(body) }));

const ICS = [
  "BEGIN:VCALENDAR",
  "BEGIN:VEVENT",
  "SUMMARY:Daily standup",
  "DTSTART;TZID=Asia/Jakarta:20260105T090000",
  "DTEND;TZID=Asia/Jakarta:20260105T093000",
  "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

beforeEach(() => {
  fetchCalendarText.mockReset();
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ role: "manager" }));
  actorContext = { cfg: testCfg(), jiraUsers: [testJiraUser({ id: 1, name: "Aziz" })], roster: {} as ActorContext["roster"], visibleIds: null };
});

describe("POST /api/performance/workload-analysis/calendar/import", () => {
  it("returns the rows the calendar implies and saves nothing", async () => {
    fetchCalendarText.mockResolvedValue(ICS);
    const body = await (await post({ person: 1, year: 2026 })).json();
    expect(body.sections.daily).toEqual([{ text: "Daily standup", hour: 0.5, remark: "Weekdays", source: "calendar" }]);
    expect(body.stats.imported).toBe(1);
    expect(fetchCalendarText).toHaveBeenCalledWith(1);
  });

  it("maps fetch errors to statuses and never leaks more than the message", async () => {
    fetchCalendarText.mockRejectedValue(new CalendarFetchError("No calendar is connected for this person.", "not_connected"));
    expect((await post({ person: 1 })).status).toBe(409);
    fetchCalendarText.mockRejectedValue(new CalendarFetchError("Google refused that address.", "rejected"));
    expect((await post({ person: 1 })).status).toBe(422);
    fetchCalendarText.mockRejectedValue(new CalendarFetchError("Could not reach Google.", "failed"));
    expect((await post({ person: 1 })).status).toBe(502);
  });

  it("validates access, scope and year", async () => {
    currentUser.mockResolvedValue(testUser({ role: "user" }));
    expect((await post({ person: 1 })).status).toBe(403);
    currentUser.mockResolvedValue(testUser({ role: "manager" }));
    expect((await post({ person: 99 })).status).toBe(404);
    expect((await post({ person: 1, year: 1800 })).status).toBe(422);
    expect(fetchCalendarText).not.toHaveBeenCalled();
  });
});
