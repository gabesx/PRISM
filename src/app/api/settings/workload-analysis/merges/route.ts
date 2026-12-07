import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { canManagePeopleGroups, groupScopeFor, loadPeopleGroupsView } from "@/lib/performance/peopleGroups";
import { MergeConflictError, inScope, mergesInScope, sanitizeMerges } from "@/lib/performance/personMerges";
import { loadMergeDetails, loadMerges, saveMerges } from "@/lib/performance/workloadAnalysisStore";

/**
 * People groups: the people merged into one in the Workload Analysis (one person with two Jira accounts, e.g. an early
 * personal-email account and the company one), saved in the workload_person_merges table.
 *
 * Administrators and managers group only the people in their performance visibility (the scope assigned to them in User Management;
 * an administrator with none assigned sees the whole organisation). A viewer is never offered, shown or able to save an account
 * outside their scope, and a group that reaches outside it is left exactly as it is.
 *
 * GET lists the groups, who is whose account, and the people that can be grouped; PUT replaces the groups within the viewer's scope.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user || !canManagePeopleGroups(user)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  const { merges, details, people } = await loadPeopleGroupsView(user);
  return NextResponse.json({ success: true, merges, details, people });
}

export async function PUT(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !canManagePeopleGroups(user)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  let body: { merges?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }
  const scope = await groupScopeFor(user);
  const clean = sanitizeMerges(body.merges);
  const ids = [...new Set(clean.flatMap((m) => [m.primaryId, ...m.aliasIds]))];
  if (ids.some((id) => !inScope(id, scope))) {
    return NextResponse.json({ success: false, message: "You can only group people you can see." }, { status: 403 });
  }
  // Only accounts that exist can be grouped; a group left with no account to fold in is dropped.
  const known = new Set((await prisma.jiraUser.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true } })).map((u) => u.id));
  const merges = sanitizeMerges(
    clean.filter((m) => known.has(m.primaryId)).map((m) => ({ primaryId: m.primaryId, aliasIds: m.aliasIds.filter((a) => known.has(a)) }))
  );
  try {
    await saveMerges(merges, user.id, scope);
  } catch (error) {
    if (error instanceof MergeConflictError) {
      return NextResponse.json({ success: false, message: error.message }, { status: 409 });
    }
    throw error;
  }
  await prisma.auditLog.create({
    data: { userId: user.id, action: "settings.workload_analysis_merges_updated", details: JSON.stringify({ groups: merges.length, accounts: merges.reduce((s, m) => s + m.aliasIds.length, 0), scoped: scope !== null }) },
  });
  return NextResponse.json({ success: true, merges: mergesInScope(await loadMerges(), scope), details: await loadMergeDetails(scope) });
}
