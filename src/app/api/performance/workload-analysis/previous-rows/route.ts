import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { loadActorContext } from "@/lib/performance/actor";
import { todayStr } from "@/lib/performance/dates";
import { loadSectionRows, resolveVisiblePerson } from "@/lib/performance/workloadAnalysisStore";

/**
 * The person's Daily..Year rows from the year before `year`, for the "copy last
 * year's rows" button. Nothing is saved here; the form shows them and Save
 * details stores them. Copies come back as typed rows (a calendar import last
 * year is not a live link this year).
 */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  const q = req.nextUrl.searchParams;
  const year = Number(q.get("year"));
  if (!Number.isInteger(year) || year < 2001 || year > Number(todayStr().slice(0, 4))) {
    return NextResponse.json({ success: false, message: "`year` must be a valid year after 2000." }, { status: 422 });
  }
  const target = await resolveVisiblePerson(user, await loadActorContext(user), Number(q.get("person")));
  if (!target) return NextResponse.json({ success: false, message: "No such person." }, { status: 404 });

  const previous = await loadSectionRows(target.id, year - 1);
  const sections = Object.fromEntries(
    Object.entries(previous).map(([id, rows]) => [id, rows.map((r) => ({ ...r, source: "manual" as const }))])
  );
  const count = Object.values(sections).reduce((n, rows) => n + rows.filter((r) => r.text || r.hour !== null).length, 0);
  return NextResponse.json({ success: true, fromYear: year - 1, sections, count });
}
