import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { loadActorContext } from "@/lib/performance/actor";
import { CalendarFetchError, fetchCalendarText } from "@/lib/performance/calendarStore";
import { todayStr } from "@/lib/performance/dates";
import { parseCalendarToSectionRows } from "@/lib/performance/icalendar";
import { resolveVisiblePerson } from "@/lib/performance/workloadAnalysisStore";

export const maxDuration = 60;

/**
 * Read the person's calendar and return the Daily…Year rows it implies. Nothing
 * is saved here — the form shows them, and Save details stores them.
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  let body: { person?: unknown; year?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }
  const year = Number(body.year ?? todayStr().slice(0, 4));
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    return NextResponse.json({ success: false, message: "`year` must be a valid year." }, { status: 422 });
  }
  const target = await resolveVisiblePerson(user, await loadActorContext(user), Number(body.person));
  if (!target) return NextResponse.json({ success: false, message: "No such person." }, { status: 404 });

  try {
    const ics = await fetchCalendarText(target.id);
    return NextResponse.json({ success: true, ...parseCalendarToSectionRows(ics, year) });
  } catch (e) {
    if (e instanceof CalendarFetchError) {
      const status = e.kind === "not_connected" ? 409 : e.kind === "rejected" ? 422 : 502;
      return NextResponse.json({ success: false, message: e.message }, { status });
    }
    console.error("Calendar import failed:", e instanceof Error ? e.name : "error"); // never the URL
    return NextResponse.json({ success: false, message: "Calendar import failed. Please try again." }, { status: 500 });
  }
}
