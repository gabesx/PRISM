import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { decryptSecret, encryptSecret, isEncryptionConfigured } from "@/lib/secretBox";

/**
 * Google's "secret address in iCal format". It is a bearer credential, so it is
 * pinned to Google's own host and shape — which also keeps the server from
 * being pointed at an arbitrary URL — stored encrypted, and never sent to a
 * client or written to a log.
 */
const ICAL_URL = /^https:\/\/calendar\.google\.com\/calendar\/ical\/[^/\s]+\/private-[A-Za-z0-9]+\/basic\.ics$/;

export const ICAL_URL_MESSAGE =
  "That doesn't look like a Google Calendar secret iCal address (https://calendar.google.com/calendar/ical/…/private-…/basic.ics).";

export const isIcalUrl = (url: string): boolean => ICAL_URL.test(url);

const FETCH_TIMEOUT_MS = 15_000;
// A real Google feed with years of history is ~10 MB (one person's was 9.8 MB).
const MAX_BYTES = 30_000_000;

export type CalendarStatus = {
  /** False when the table is not there yet (migration not applied). */
  available: boolean;
  connected: boolean;
  lastFetchedAt: string | null;
  lastError: string | null;
};

const isMissingTable = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2021";

export async function getCalendarStatus(jiraUserId: number): Promise<CalendarStatus> {
  try {
    const row = await prisma.personCalendar.findUnique({
      where: { jiraUserId },
      select: { lastFetchedAt: true, lastError: true },
    });
    return {
      available: true,
      connected: row != null,
      lastFetchedAt: row?.lastFetchedAt?.toISOString() ?? null,
      lastError: row?.lastError ?? null,
    };
  } catch (e) {
    if (isMissingTable(e)) return { available: false, connected: false, lastFetchedAt: null, lastError: null };
    throw e;
  }
}

export async function saveCalendarUrl(jiraUserId: number, url: string): Promise<void> {
  if (!isEncryptionConfigured()) throw new Error("SETTINGS_ENCRYPTION_KEY is not configured.");
  const icalUrl = encryptSecret(url);
  await prisma.personCalendar.upsert({
    where: { jiraUserId },
    create: { jiraUserId, icalUrl },
    update: { icalUrl, lastError: null, lastFetchedAt: null },
  });
}

export async function deleteCalendar(jiraUserId: number): Promise<void> {
  await prisma.personCalendar.deleteMany({ where: { jiraUserId } });
}

export class CalendarFetchError extends Error {
  constructor(
    message: string,
    readonly kind: "not_connected" | "rejected" | "failed"
  ) {
    super(message);
  }
}

/** The raw iCal text for this person, recording the outcome on their row. */
export async function fetchCalendarText(jiraUserId: number): Promise<string> {
  const row = await prisma.personCalendar.findUnique({ where: { jiraUserId }, select: { icalUrl: true } });
  if (!row) throw new CalendarFetchError("No calendar is connected for this person.", "not_connected");

  const record = (lastError: string | null) =>
    prisma.personCalendar.update({
      where: { jiraUserId },
      data: { lastError, ...(lastError === null ? { lastFetchedAt: new Date() } : {}) },
    });

  let url: string;
  try {
    url = decryptSecret(row.icalUrl);
  } catch {
    await record("Stored address could not be decrypted.");
    throw new CalendarFetchError("The stored calendar address can't be read — save it again.", "failed");
  }
  if (!isIcalUrl(url)) {
    await record("Stored address is not a Google iCal address.");
    throw new CalendarFetchError(ICAL_URL_MESSAGE, "rejected");
  }

  let text: string;
  try {
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), cache: "no-store" });
    if (res.status === 404 || res.status === 403 || res.status === 401 || (res.status >= 300 && res.status < 400)) {
      await record(`Google refused the address (HTTP ${res.status}).`);
      throw new CalendarFetchError(
        "Google refused that address. Ask the calendar owner for a fresh secret iCal address.",
        "rejected"
      );
    }
    if (!res.ok) {
      await record(`Google answered HTTP ${res.status}.`);
      throw new CalendarFetchError("Google Calendar is unavailable right now. Try again shortly.", "failed");
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_BYTES) {
      await record("Calendar feed is too large.");
      throw new CalendarFetchError("That calendar feed is too large to import.", "failed");
    }
    text = new TextDecoder().decode(buf);
  } catch (e) {
    if (e instanceof CalendarFetchError) throw e;
    await record("Could not reach Google Calendar.");
    throw new CalendarFetchError("Could not reach Google Calendar. Try again shortly.", "failed");
  }
  if (!text.includes("BEGIN:VCALENDAR")) {
    await record("Response was not an iCal feed.");
    throw new CalendarFetchError("Google didn't return a calendar for that address.", "rejected");
  }
  await record(null);
  return text;
}
