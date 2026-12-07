import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { loadActorContext } from "@/lib/performance/actor";
import { ICAL_URL_MESSAGE, deleteCalendar, getCalendarStatus, isIcalUrl, saveCalendarUrl } from "@/lib/performance/calendarStore";
import { resolveVisiblePerson } from "@/lib/performance/workloadAnalysisStore";

const forbidden = () => NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });

async function authorize(personRaw: unknown, { admin }: { admin: boolean }) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) return { error: forbidden() };
  // The address is a credential: only admins may set or remove it.
  if (admin && !hasPermission(user, "manage_settings")) return { error: forbidden() };
  const target = await resolveVisiblePerson(user, await loadActorContext(user), Number(personRaw));
  if (!target) return { error: NextResponse.json({ success: false, message: "No such person." }, { status: 404 }) };
  return { user, target };
}

/** Connection status only — the address itself is never returned. */
export async function GET(req: NextRequest) {
  const auth = await authorize(req.nextUrl.searchParams.get("person"), { admin: false });
  if (auth.error) return auth.error;
  return NextResponse.json({ success: true, calendar: await getCalendarStatus(auth.target.id) });
}

export async function PUT(req: NextRequest) {
  let body: { person?: unknown; url?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }
  const auth = await authorize(body.person, { admin: true });
  if (auth.error) return auth.error;

  const url = typeof body.url === "string" ? body.url.trim() : "";
  if (!isIcalUrl(url)) return NextResponse.json({ success: false, message: ICAL_URL_MESSAGE }, { status: 422 });

  try {
    await saveCalendarUrl(auth.target.id, url);
  } catch {
    return NextResponse.json(
      { success: false, message: "Could not save the address. SETTINGS_ENCRYPTION_KEY must be configured, and the calendar table created." },
      { status: 503 }
    );
  }
  // No address in the log — only that one was set.
  await prisma.auditLog.create({
    data: { userId: auth.user.id, action: "workload_analysis.calendar_connected", details: JSON.stringify({ jiraUserId: auth.target.id }) },
  });
  return NextResponse.json({ success: true, calendar: await getCalendarStatus(auth.target.id) });
}

export async function DELETE(req: NextRequest) {
  const auth = await authorize(req.nextUrl.searchParams.get("person"), { admin: true });
  if (auth.error) return auth.error;
  await deleteCalendar(auth.target.id);
  await prisma.auditLog.create({
    data: { userId: auth.user.id, action: "workload_analysis.calendar_removed", details: JSON.stringify({ jiraUserId: auth.target.id }) },
  });
  return NextResponse.json({ success: true, calendar: await getCalendarStatus(auth.target.id) });
}
