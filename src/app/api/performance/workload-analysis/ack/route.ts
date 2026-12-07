import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { loadActorContext } from "@/lib/performance/actor";
import { ACK_ROLES, canAckAs } from "@/lib/performance/workloadAnalysis";
import { contentVersion, formVersion, loadFormState, resolveVisiblePerson, setAck, withPersonLock } from "@/lib/performance/workloadAnalysisStore";

/**
 * Tick or untick one signatory ("Dibuat / Diverifikasi / Disetujui oleh") on a
 * person's form for one year. Only the signatory (their own name on the form)
 * or an admin may do it, so a sign-off means what it says. It is its own request
 * so saving the form never overwrites a tick, and it records who and when.
 */
export async function PUT(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  let body: { person?: unknown; year?: unknown; role?: unknown; acknowledged?: unknown; formVersion?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }
  const role = ACK_ROLES.find((r) => r === body.role);
  const year = Number(body.year);
  if (!role || typeof body.acknowledged !== "boolean" || !Number.isInteger(year) || year < 2000 || year > 2100) {
    return NextResponse.json({ success: false, message: "`role`, `year` and `acknowledged` are required." }, { status: 422 });
  }
  // A tick says "I have seen this form". It must name the version of the form the signatory was looking at.
  if (body.acknowledged && typeof body.formVersion !== "string") {
    return NextResponse.json({ success: false, message: "`formVersion` is required to acknowledge." }, { status: 422 });
  }

  try {
    const target = await resolveVisiblePerson(user, await loadActorContext(user), Number(body.person));
    if (!target) return NextResponse.json({ success: false, message: "No such person." }, { status: 404 });

    // Under the same per-person lock as a save: this request sees either the form before a concurrent save or
    // after it (with that save's ticks already cleared), never a half-way state, and cannot write stale acks back.
    const outcome = await withPersonLock(target.id, async (tx) => {
      const state = await loadFormState(tx, target.id, year);
      const signatory = state.profile[role];
      // A tick against a blank name would sign off for nobody.
      if (body.acknowledged && !signatory) return { status: 422, message: "Save a name for this signatory first." } as const;
      // Authorized by the user id the box is linked to, never by how the typed name compares to the viewer's.
      if (!canAckAs({ id: user.id, isAdmin: hasPermission(user, "manage_settings") }, state.signatoryUserIds[role])) {
        return {
          status: 403,
          message: `Only ${signatory || "the signatory"} or an admin can ${body.acknowledged ? "acknowledge" : "remove the acknowledgement of"} this box.`,
        } as const;
      }
      if (body.acknowledged && body.formVersion !== formVersion({ profile: state.profile, entries: state.projectEntries, rows: state.sectionRows, signatoryUserIds: state.signatoryUserIds })) {
        return {
          status: 409,
          message: "The form changed after you opened it. Reload the page and check it before acknowledging.",
        } as const;
      }
      // The tick records who ticked (by id) and what content it covered, so a later change of link can tell whether it still stands.
      const covered = contentVersion({ profile: state.profile, entries: state.projectEntries, rows: state.sectionRows });
      const acks = await setAck(tx, target.id, year, role, body.acknowledged ? { at: new Date().toISOString(), by: user.name, byUserId: user.id, contentVersion: covered } : null);
      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: body.acknowledged ? "workload_analysis.acknowledged" : "workload_analysis.acknowledgement_removed",
          details: JSON.stringify({ jiraUserId: target.id, role, year }),
        },
      });
      return { acks } as const;
    });
    if ("status" in outcome) return NextResponse.json({ success: false, message: outcome.message }, { status: outcome.status });
    return NextResponse.json({ success: true, acks: outcome.acks });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2024" || error.code === "P2028")) {
      return NextResponse.json(
        { success: false, message: "The database is busy right now. Please try again in a moment." },
        { status: 503 }
      );
    }
    console.error("Workload analysis acknowledgement failed:", error instanceof Error ? error.name : "error");
    return NextResponse.json({ success: false, message: "Could not update the acknowledgement. Please try again." }, { status: 500 });
  }
}
