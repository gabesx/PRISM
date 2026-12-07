import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));

process.env.SETTINGS_ENCRYPTION_KEY = "test-encryption-key-16+chars";
const { encryptSecret } = await import("@/lib/secretBox");
const { CalendarFetchError, fetchCalendarText, isIcalUrl } = await import("./calendarStore");

const URL_OK = "https://calendar.google.com/calendar/ical/abdul.aziz%40allofresh.id/private-abc123DEF/basic.ics";

describe("isIcalUrl", () => {
  it("accepts only Google's secret iCal address shape", () => {
    expect(isIcalUrl(URL_OK)).toBe(true);
    for (const bad of [
      "http://calendar.google.com/calendar/ical/x/private-abc/basic.ics",
      "https://evil.example/calendar/ical/x/private-abc/basic.ics",
      "https://calendar.google.com.evil.example/calendar/ical/x/private-abc/basic.ics",
      "https://calendar.google.com/calendar/ical/x/public/basic.ics",
      "https://calendar.google.com/calendar/embed?src=x",
      "https://calendar.google.com/calendar/ical/x/private-abc/basic.ics?x=1",
      "",
    ]) {
      expect(isIcalUrl(bad)).toBe(false);
    }
  });
});

describe("fetchCalendarText", () => {
  beforeEach(() => {
    db.reset();
    db.on("personCalendar.update", {});
    vi.unstubAllGlobals();
  });

  it("409-style error when nothing is connected", async () => {
    db.on("personCalendar.findUnique", null);
    await expect(fetchCalendarText(1)).rejects.toMatchObject({ kind: "not_connected" });
  });

  it("decrypts the address, fetches it without following redirects, and returns the text", async () => {
    db.on("personCalendar.findUnique", { icalUrl: encryptSecret(URL_OK) });
    const fetchMock = vi.fn().mockResolvedValue(new Response("BEGIN:VCALENDAR\r\nEND:VCALENDAR", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await fetchCalendarText(1)).toContain("BEGIN:VCALENDAR");
    expect(fetchMock).toHaveBeenCalledWith(URL_OK, expect.objectContaining({ redirect: "manual" }));
  });

  it("maps Google refusing the address to a 'rejected' error that never contains the URL", async () => {
    db.on("personCalendar.findUnique", { icalUrl: encryptSecret(URL_OK) });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope", { status: 404 })));
    const err = await fetchCalendarText(1).catch((e) => e);
    expect(err).toBeInstanceOf(CalendarFetchError);
    expect(err.kind).toBe("rejected");
    expect(err.message).not.toContain("private-");
  });

  it("refuses a stored address that is not a Google iCal URL, without fetching", async () => {
    db.on("personCalendar.findUnique", { icalUrl: encryptSecret("https://evil.example/x") });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchCalendarText(1)).rejects.toMatchObject({ kind: "rejected" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("turns a network failure and a non-calendar body into errors", async () => {
    db.on("personCalendar.findUnique", { icalUrl: encryptSecret(URL_OK) });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("boom")));
    await expect(fetchCalendarText(1)).rejects.toMatchObject({ kind: "failed" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>login</html>", { status: 200 })));
    await expect(fetchCalendarText(1)).rejects.toMatchObject({ kind: "rejected" });
  });
});
