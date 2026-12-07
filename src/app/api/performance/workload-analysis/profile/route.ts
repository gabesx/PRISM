import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { loadActorContext } from "@/lib/performance/actor";
import { ACK_ROLES, PROFILE_DATE_FIELDS, PROFILE_FIELDS, acksForYear, canAckAs, employmentDatesValid, formContentChanged, planSignatoryUsers, sanitizeProfile, signatoryLinkChanged, ackedRolesOf, describeRoleChanges, resolveAcksForRoleChanges, type AckEvidence, type AcksByYear, sanitizeProjectEntries, sanitizeSectionRows } from "@/lib/performance/workloadAnalysis";
import { contentVersion, formVersion, loadFormState, resolveVisiblePerson, saveProfile, saveProjectEntries, saveSectionRows, withPersonLock, writeAcks } from "@/lib/performance/workloadAnalysisStore";

/**
 * Save one person's form fields (Departemen, Nama Jabatan, Level, remark,
 * signatories). Anyone who may open that person may edit — the same scope
 * check as the read — and every save is audited.
 *
 * Signatory names are display text; each box is also linked to the app user it
 * names (see planSignatoryUsers), and only that user or an admin may tick it. So
 * a non-admin cannot nominate themselves as Verifier/Approver and then sign.
 */
export async function PUT(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: { person?: unknown; profile?: unknown; year?: unknown; project?: unknown; sections?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }

  try {
    const ctx = await loadActorContext(user);
    const target = await resolveVisiblePerson(user, ctx, Number(body.person));
    if (!target) {
      return NextResponse.json({ success: false, message: "No such person." }, { status: 404 });
    }

    // Validate everything before writing anything, so a bad year can't leave a half-saved form.
    const year = Number(body.year);
    if ((body.project !== undefined || body.sections !== undefined) && (!Number.isInteger(year) || year < 2000 || year > 2100)) {
      return NextResponse.json({ success: false, message: "`year` is required with `project` or `sections`." }, { status: 422 });
    }
    const profile = sanitizeProfile(body.profile);
    if (!employmentDatesValid(profile)) {
      return NextResponse.json({ success: false, message: "Resign date can't be before the first join date." }, { status: 422 });
    }
    const project = body.project !== undefined ? sanitizeProjectEntries(body.project) : null;

    const sections = body.sections !== undefined ? sanitizeSectionRows(body.sections) : null;

    const isAdmin = hasPermission(user, "manage_settings");

    // One person's form is changed by one request at a time. Everything below, from reading what is stored to
    // clearing ticks and writing the new content, runs under that lock in one transaction, so a tick cannot land
    // between the read of the old form and the write of the new one and survive for content nobody signed.
    const outcome = await withPersonLock(target.id, async (tx) => {
      const before = await loadFormState(tx, target.id, Number.isInteger(year) ? year : null);

      // Who each signatory box belongs to. Decided before anything is written, so a refused save cannot clear anyone's ticks.
      // Resolving a typed name needs the active users, so read them only when a name is new or an admin may (re)link one.
      const named = ACK_ROLES.filter((r) => profile[r] !== "");
      const needsUsers = named.length > 0 && (isAdmin || named.some((r) => profile[r] !== before.profile[r]));
      const users = needsUsers ? await tx.user.findMany({ where: { isActive: true, deletedAt: null }, select: { id: true, name: true, email: true } }) : [];
      // The app accounts that ARE this form's person (linked, or the same email), as the People page decides "self".
      const subjectRow = needsUsers ? await tx.jiraUser.findFirst({ where: { id: target.id, deletedAt: null }, select: { appUserId: true, email: true } }) : null;
      const subjectEmail = subjectRow?.email?.trim().toLowerCase() ?? "";
      const subjectUserIds = new Set(
        users.filter((u) => u.id === subjectRow?.appUserId || (subjectEmail !== "" && u.email.trim().toLowerCase() === subjectEmail)).map((u) => u.id)
      );
      const plan = planSignatoryUsers({
        editor: { id: user.id, isAdmin },
        isOwnForm: subjectUserIds.has(user.id),
        next: { creator: profile.creator, verifier: profile.verifier, approver: profile.approver },
        current: { names: before.profile, ids: before.signatoryUserIds },
        users,
        subjectUserIds,
        ackedRoles: ackedRolesOf(before.acks),
      });
      if (!plan.ok) return { kind: "refused", role: plan.role, reason: plan.reason } as const;

      // A sign-off covers the form as it was signed. Two rules, both decided here under the lock:
      //  1. the form changed (header, signatories or the person a box is linked to, dates, or the year's hours and rows): that year's
      //     ticks no longer apply. With no year given only the person-level fields can be compared, and every year's ticks go;
      //  2. a signatory box changed hands (assigned, replaced, removed, re-linked): that box's ticks go in EVERY year, because the
      //     person who gave them is no longer the signatory. The one exception is a box that only gained the link it never had:
      //     its tick stays only when the tick's recorded actor is the newly linked user (by id) and the content is the content
      //     that was acknowledged. A name alone proves nothing. What was removed is written to the audit log as evidence.
      const hasYear = Number.isInteger(year);
      const yearAcksBefore = hasYear ? acksForYear(before.acks, year) : {};
      const hasTicks = hasYear ? Object.keys(yearAcksBefore).length > 0 : Object.keys(before.acks).length > 0;
      const contentChanged =
        formContentChanged(
          { profile: before.profile, entries: before.projectEntries, rows: before.sectionRows },
          { profile, entries: project ?? undefined, rows: sections ?? undefined }
        ) || signatoryLinkChanged(before.signatoryUserIds, plan.ids);
      const contentCleared: AckEvidence[] = [];
      let acks: AcksByYear = {};
      for (const [y, byRole] of Object.entries(before.acks)) acks[y] = { ...byRole };
      if (hasTicks && contentChanged) {
        for (const [y, byRole] of Object.entries(acks)) {
          if (hasYear && Number(y) !== year) continue;
          for (const role of ACK_ROLES) {
            const t = byRole[role];
            if (t) contentCleared.push({ year: Number(y), role, at: t.at, by: t.by, byUserId: t.byUserId ?? null, reason: "content_changed" });
          }
          delete acks[y];
        }
      }
      const changes = describeRoleChanges({ names: before.profile, ids: before.signatoryUserIds }, { names: profile, ids: plan.ids });
      // A box that only gained a link needs the current content version of every year it has a tick in.
      const linkedRoles = new Set(changes.filter((c) => c.kind === "linked").map((c) => c.role));
      const versions = new Map<number, string>();
      for (const [y, byRole] of Object.entries(acks)) {
        if (![...linkedRoles].some((r) => byRole[r])) continue;
        const sameYear = hasYear && Number(y) === year;
        const st = sameYear ? null : await loadFormState(tx, target.id, Number(y));
        versions.set(Number(y), contentVersion({ profile, entries: sameYear ? (project ?? before.projectEntries) : st!.projectEntries, rows: sameYear ? (sections ?? before.sectionRows) : st!.sectionRows }));
      }
      const resolved = resolveAcksForRoleChanges(acks, changes, (y) => versions.get(y) ?? null);
      acks = resolved.acks;
      if (JSON.stringify(acks) !== JSON.stringify(before.acks)) await writeAcks(tx, target.id, acks);
      const yearAcksAfter = hasYear ? acksForYear(acks, year) : {};
      const acksCleared = Object.keys(yearAcksAfter).length < Object.keys(yearAcksBefore).length;

      await saveProfile(tx, target.id, profile, user.id, plan.ids);
      if (project) await saveProjectEntries(tx, target.id, year, project, user.id);
      if (sections) await saveSectionRows(tx, target.id, year, sections, user.id);
      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "workload_analysis.profile_updated",
          // field names only — the values are free text about a person
          details: JSON.stringify({
            jiraUserId: target.id,
            fields: [...PROFILE_FIELDS, ...PROFILE_DATE_FIELDS].filter((f) => profile[f] !== ""),
            ...(project ? { year, projectEntries: Object.keys(project).length } : {}),
            ...(sections ? { year, sectionRows: Object.values(sections).reduce((n, r) => n + r.length, 0) } : {}),
          }),
        },
      });
      // Who changed a signatory assignment, when (the audit row's time), from which user id to which, and what happened to the ticks.
      for (const c of changes) {
        await tx.auditLog.create({
          data: {
            userId: user.id,
            action: "workload_analysis.signatory_changed",
            details: JSON.stringify({
              jiraUserId: target.id,
              role: c.role,
              kind: c.kind,
              previousUserId: c.previousUserId,
              nextUserId: c.nextUserId,
              // Everything this box lost, whichever rule removed it (the assignment itself, or the form changing in the same save).
              removedAcks: [...contentCleared.filter((e) => e.role === c.role), ...resolved.removed.filter((e) => e.role === c.role)],
              keptAcks: resolved.kept.filter((e) => e.role === c.role),
            }),
          },
        });
      }
      if (contentCleared.length > 0) {
        await tx.auditLog.create({
          data: { userId: user.id, action: "workload_analysis.acknowledgements_cleared", details: JSON.stringify({ jiraUserId: target.id, year: hasYear ? year : null, removedAcks: contentCleared }) },
        });
      }
      // The version a tick must carry is computed from what is now stored, read back the way the form's own load reads it, not from
      // the request body: the two can differ (blank rows, normalized text), and a signatory ticking right after a save would be refused.
      const after = await loadFormState(tx, target.id, hasYear ? year : null);
      return {
        kind: "saved",
        ids: plan.ids,
        acksCleared,
        acks: yearAcksAfter,
        // Acknowledgements removed because a box was just linked and their identity or content could not be verified: they must be given again.
        acksToRenew: resolved.removed.filter((e) => e.reason !== "assignment_changed").length,
        formVersion: formVersion({ profile: after.profile, entries: after.projectEntries, rows: after.sectionRows, signatoryUserIds: after.signatoryUserIds }),
      } as const;
    });

    if (outcome.kind === "refused") {
      const { role, reason } = outcome;
      const what = role === "creator" ? "Creator on someone else's form" : role;
      return NextResponse.json(
        {
          success: false,
          message:
            reason === "acknowledged"
              ? `The ${role} has already acknowledged this form, so only an admin can replace or remove them.`
              : reason === "subject"
                ? `The person this form is about can't be its ${what}. Name someone else, or ask an admin.`
                : `You can't name yourself as ${what}. Ask an admin or the person who should sign.`,
        },
        { status: 403 }
      );
    }
    const { ids, acksCleared, acksToRenew, acks, formVersion: version } = outcome;
    return NextResponse.json({
      success: true,
      profile,
      project,
      sections,
      acks,
      acksCleared,
      acksToRenew,
      // Echoed back with a tick: a tick given on an older view of the form is refused.
      formVersion: version,
      unlinkedSignatories: ACK_ROLES.filter((r) => profile[r] !== "" && ids[r] === null),
      // The names just saved decide which signatory boxes this viewer may tick.
      ackAllowed: Object.fromEntries(ACK_ROLES.map((r) => [r, canAckAs({ id: user.id, isAdmin }, ids[r])])),
    });
  } catch (error) {
    // Pool exhaustion (P2024), or a transaction that could not start or finish in time (P2028: waiting on another save of the same person), after the 20 s wait used to surface as a bare 500 the
    // form reported as "network error". Say what happened; saving again is safe
    // (each save replaces the whole form), which matters because it can strike mid-way.
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2024" || error.code === "P2028")) {
      return NextResponse.json(
        { success: false, message: "The database is busy right now, so your changes may not have been saved. Click Save details again in a moment." },
        { status: 503 }
      );
    }
    console.error("Workload analysis save failed:", error instanceof Error ? error.name : "error");
    return NextResponse.json({ success: false, message: "Could not save. Please try again." }, { status: 500 });
  }
}
