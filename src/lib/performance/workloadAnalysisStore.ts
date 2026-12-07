import { createHash } from "node:crypto";
import { Prisma, type User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getSetting, setSetting } from "@/lib/settings";
import type { ActorContext } from "./actor";
import type { CalendarStatus } from "./calendarStore";
import { isSelfJiraUser } from "./visibility";
import { MergeConflictError, inScope, sanitizeMerges, type PersonMerge } from "./personMerges";
import {
  TEMPLATE_KEY,
  contentFingerprint,
  formFingerprint,
  profileFromRow,
  profileToRow,
  sanitizeAcksByYear,
  signatoryIdsFromRow,
  type Ack,
  type Acks,
  type AckRole,
  type AcksByYear,
  sanitizeProjectEntries,
  sanitizeSectionRows,
  sanitizeTemplate,
  type Profile,
  type SignatoryUserIds,
  type ProjectEntries,
  type SectionRows,
  type TemplateConfig,
} from "./workloadAnalysis";

/** A Prisma client or the transaction client handed out by withPersonLock. */
export type Db = Prisma.TransactionClient;

// Namespace for the per-person advisory lock (any constant; the lock is (namespace, jira_user id)).
const PERSON_LOCK_NAMESPACE = 7421;

/**
 * Run `fn` in a transaction that holds a per-person lock, so two requests about the same
 * person's form (a save and a tick, or two saves) run one after the other, each reading what the
 * previous one committed. Without it a tick can land between a save's read of the old content and its
 * write of the new, and approval survives for content nobody signed; or a tick's read-modify-write of
 * the acks can restore ticks a save just cleared. The lock is transaction-scoped (released on
 * commit/rollback, safe behind a transaction pooler) and every write helper below requires the
 * transaction client, so it cannot be skipped by accident.
 */
export async function withPersonLock<T>(jiraUserId: number, fn: (tx: Db) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      // $executeRaw, not $queryRaw: the function returns void, which $queryRaw cannot deserialize.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${PERSON_LOCK_NAMESPACE}::int, ${jiraUserId}::int)`;
      return fn(tx);
    },
    { maxWait: 10_000, timeout: 30_000 }
  );
}

/**
 * The Jira user the viewer may open, or null — missing and out-of-scope are
 * the same answer, as on the People page. Viewing yourself always works.
 */
export async function resolveVisiblePerson(user: User, ctx: ActorContext, personId: number) {
  const target = Number.isInteger(personId) ? ctx.jiraUsers.find((u) => u.id === personId) : undefined;
  if (!target) return null;
  if (ctx.visibleIds !== null && !ctx.visibleIds.includes(target.id) && !(await isSelfJiraUser(user, target.id))) {
    return null;
  }
  return target;
}

// ---- per-person header + signatories: workload_analysis_profiles ----

export async function loadProfile(jiraUserId: number): Promise<Profile> {
  const row = await prisma.workloadAnalysisProfile.findUnique({ where: { jiraUserId } });
  return profileFromRow(row);
}

/** The stored signatory names and the app user each box is linked to. */
export async function loadSignatories(jiraUserId: number, db: Db = prisma): Promise<{ names: Pick<Profile, "creator" | "verifier" | "approver">; ids: SignatoryUserIds }> {
  const row = await db.workloadAnalysisProfile.findUnique({ where: { jiraUserId } });
  const { creator, verifier, approver } = profileFromRow(row);
  return { names: { creator, verifier, approver }, ids: signatoryIdsFromRow(row) };
}

export async function saveProfile(db: Db, jiraUserId: number, profile: Profile, updatedByUserId: number, signatoryIds: SignatoryUserIds): Promise<void> {
  const links = { creatorUserId: signatoryIds.creator, verifierUserId: signatoryIds.verifier, approverUserId: signatoryIds.approver };
  await db.workloadAnalysisProfile.upsert({
    where: { jiraUserId },
    create: { jiraUserId, ...profileToRow(profile), ...links, updatedByUserId },
    update: { ...profileToRow(profile), ...links, updatedByUserId },
  });
}

// ---- Daily..Year rows, per person and year: workload_analysis_rows ----

export async function loadSectionRows(jiraUserId: number, year: number): Promise<SectionRows> {
  const rows = await prisma.workloadAnalysisRow.findMany({
    where: { jiraUserId, year },
    orderBy: [{ sectionId: "asc" }, { position: "asc" }],
  });
  return groupSectionRows(rows);
}

type WorkloadRowRecord = { sectionId: string; position: number; text: string; hour: number | null; remark: string; source: string };

function groupSectionRows(rows: WorkloadRowRecord[]): SectionRows {
  const grouped: Record<string, { text: string; hour: number | null; remark: string; source: string }[]> = {};
  for (const r of rows) {
    const list = (grouped[r.sectionId] ??= []);
    // Positions are the row's place on the sheet; keep gaps as blank rows.
    while (list.length < r.position) list.push({ text: "", hour: null, remark: "", source: "manual" });
    list[r.position] = { text: r.text, hour: r.hour, remark: r.remark, source: r.source };
  }
  return sanitizeSectionRows(grouped);
}

/** Replace the person's rows for `year` with exactly `rows` (the form is saved as a whole). */
export async function saveSectionRows(
  db: Db,
  jiraUserId: number,
  year: number,
  rows: SectionRows,
  updatedByUserId: number
): Promise<void> {
  const data = Object.entries(rows).flatMap(([sectionId, list]) =>
    list.map((r, position) => ({
      jiraUserId,
      year,
      sectionId,
      position,
      text: r.text,
      hour: r.hour,
      remark: r.remark,
      source: r.source ?? "manual",
      updatedByUserId,
    }))
  );
  await db.workloadAnalysisRow.deleteMany({ where: { jiraUserId, year } });
  await db.workloadAnalysisRow.createMany({ data });
}

// ---- PROJECT BASIC hours/remarks per epic and year: workload_analysis_project_hours ----

export async function loadProjectEntries(jiraUserId: number, year: number): Promise<ProjectEntries> {
  const rows = await prisma.workloadAnalysisProjectHour.findMany({ where: { jiraUserId, year } });
  return sanitizeProjectEntries(Object.fromEntries(rows.map((r) => [r.epicName, { hour: r.hour, remark: r.remark }])));
}

export async function saveProjectEntries(
  db: Db,
  jiraUserId: number,
  year: number,
  entries: ProjectEntries,
  updatedByUserId: number
): Promise<void> {
  const data = Object.entries(entries).map(([epicName, e]) => ({
    jiraUserId,
    year,
    epicName,
    hour: e.hour,
    remark: e.remark,
    updatedByUserId,
  }));
  await db.workloadAnalysisProjectHour.deleteMany({ where: { jiraUserId, year } });
  await db.workloadAnalysisProjectHour.createMany({ data });
}

// ---- global template (admin): stays one setting, it is tiny and shared ----

/** The people merged into one (see personMerges.ts): the workload_person_merges table, grouped by the person kept. */
export async function loadMerges(db: Db = prisma): Promise<PersonMerge[]> {
  const rows = await db.workloadPersonMerge.findMany({ select: { aliasJiraUserId: true, primaryJiraUserId: true }, orderBy: { id: "asc" } });
  const byPrimary = new Map<number, number[]>();
  for (const r of rows) byPrimary.set(r.primaryJiraUserId, [...(byPrimary.get(r.primaryJiraUserId) ?? []), r.aliasJiraUserId]);
  return sanitizeMerges([...byPrimary].map(([primaryId, aliasIds]) => ({ primaryId, aliasIds })));
}

/** Who is whose account: each merged account, the person it belongs to, who merged it and when. */
export type MergeDetail = {
  aliasId: number;
  aliasName: string;
  aliasEmail: string | null;
  aliasActive: boolean;
  primaryId: number;
  primaryName: string;
  primaryEmail: string | null;
  mergedAt: string;
  mergedBy: string | null;
};

export async function loadMergeDetails(scope: number[] | null = null, db: Db = prisma): Promise<MergeDetail[]> {
  const all = await db.workloadPersonMerge.findMany({
    include: { alias: { select: { name: true, email: true, isActive: true } }, primary: { select: { name: true, email: true } } },
    orderBy: [{ primaryJiraUserId: "asc" }, { id: "asc" }],
  });
  // Only the groups wholly inside the viewer's scope (see mergesInScope).
  const outside = new Set(all.filter((r) => !inScope(r.aliasJiraUserId, scope) || !inScope(r.primaryJiraUserId, scope)).map((r) => r.primaryJiraUserId));
  const rows = all.filter((r) => !outside.has(r.primaryJiraUserId));
  const userIds = [...new Set(rows.map((r) => r.createdByUserId).filter((id): id is number => id != null))];
  const users = userIds.length > 0 ? await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  return rows.map((r) => ({
    aliasId: r.aliasJiraUserId,
    aliasName: r.alias.name,
    aliasEmail: r.alias.email,
    aliasActive: r.alias.isActive,
    primaryId: r.primaryJiraUserId,
    primaryName: r.primary.name,
    primaryEmail: r.primary.email,
    mergedAt: r.createdAt.toISOString(),
    mergedBy: r.createdByUserId != null ? names.get(r.createdByUserId) ?? null : null,
  }));
}

/**
 * Replace the merges with `merges`, within `scope`: null replaces them all, otherwise only the groups wholly inside the scope are
 * touched and every other group is left exactly as it is. Accounts already merged the same way keep their original who/when; new
 * ones are stamped with `userId`. One transaction, so a failed save leaves the old merges as they were. Throws MergeConflictError
 * when a group would take an account that already belongs to a group outside the scope.
 */
export async function saveMerges(merges: PersonMerge[], userId: number, scope: number[] | null = null): Promise<void> {
  const clean = sanitizeMerges(merges);
  const wanted = new Map<number, number>(clean.flatMap((m) => m.aliasIds.map((a) => [a, m.primaryId] as const)));
  const accounts = new Set(clean.flatMap((m) => [m.primaryId, ...m.aliasIds]));
  await prisma.$transaction(async (tx) => {
    const existing = await tx.workloadPersonMerge.findMany({ select: { id: true, aliasJiraUserId: true, primaryJiraUserId: true } });
    // A group is the viewer's to change only if all of it is in scope; the rest is locked.
    const lockedPrimaries = new Set(existing.filter((r) => !inScope(r.aliasJiraUserId, scope) || !inScope(r.primaryJiraUserId, scope)).map((r) => r.primaryJiraUserId));
    const locked = existing.filter((r) => lockedPrimaries.has(r.primaryJiraUserId));
    const owned = existing.filter((r) => !lockedPrimaries.has(r.primaryJiraUserId));
    const taken = new Set(locked.flatMap((r) => [r.aliasJiraUserId, r.primaryJiraUserId]));
    const clash = [...accounts].filter((a) => taken.has(a));
    if (clash.length > 0) throw new MergeConflictError(clash);
    const keep = owned.filter((r) => wanted.get(r.aliasJiraUserId) === r.primaryJiraUserId);
    const keepAliases = new Set(keep.map((r) => r.aliasJiraUserId));
    await tx.workloadPersonMerge.deleteMany({ where: { id: { in: owned.filter((r) => !keepAliases.has(r.aliasJiraUserId)).map((r) => r.id) } } });
    const fresh = [...wanted].filter(([alias]) => !keepAliases.has(alias));
    if (fresh.length > 0) {
      await tx.workloadPersonMerge.createMany({ data: fresh.map(([aliasJiraUserId, primaryJiraUserId]) => ({ aliasJiraUserId, primaryJiraUserId, createdByUserId: userId })) });
    }
  });
}

export async function loadTemplate(): Promise<TemplateConfig> {
  return sanitizeTemplate(await getSetting<unknown>(TEMPLATE_KEY));
}

export async function saveTemplate(template: TemplateConfig): Promise<void> {
  await setSetting(TEMPLATE_KEY, template);
}

// ---- everything the form needs for one person, on ONE connection ----

export type PersonSnapshot = {
  profile: Profile;
  /** The app user each signatory box is linked to; only that user (or an admin) may tick it. */
  signatoryUserIds: SignatoryUserIds;
  /** Every year's sign-offs; pick one with acksForYear. */
  acks: AcksByYear;
  projectEntries: ProjectEntries;
  sectionRows: SectionRows;
  calendar: CalendarStatus;
};

/**
 * The four small per-person reads as a single batch (one connection, run in
 * order). Fired as four parallel queries they each take a connection from a
 * small pool, and two page loads at once were enough to starve a save of its
 * own (Prisma P2024, after a 20 s wait).
 */
export async function loadPersonSnapshot(jiraUserId: number, year: number): Promise<PersonSnapshot> {
  const reads = (withCalendar: boolean) =>
    prisma.$transaction([
      prisma.workloadAnalysisProfile.findUnique({ where: { jiraUserId } }),
      prisma.workloadAnalysisProjectHour.findMany({ where: { jiraUserId, year } }),
      prisma.workloadAnalysisRow.findMany({ where: { jiraUserId, year }, orderBy: [{ sectionId: "asc" }, { position: "asc" }] }),
      ...(withCalendar ? [prisma.personCalendar.findUnique({ where: { jiraUserId }, select: { lastFetchedAt: true, lastError: true } })] : []),
    ]);
  let calendar: CalendarStatus;
  let result;
  try {
    result = await reads(true);
    const row = result[3] as { lastFetchedAt: Date | null; lastError: string | null } | null;
    calendar = {
      available: true,
      connected: row != null,
      lastFetchedAt: row?.lastFetchedAt?.toISOString() ?? null,
      lastError: row?.lastError ?? null,
    };
  } catch (e) {
    // Calendar table not created yet: the rest of the form still loads.
    if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2021")) throw e;
    result = await reads(false);
    calendar = { available: false, connected: false, lastFetchedAt: null, lastError: null };
  }
  const profileRow = result[0];
  const hourRows = result[1];
  const rowRows = result[2];
  return {
    profile: profileFromRow(profileRow),
    signatoryUserIds: signatoryIdsFromRow(profileRow),
    acks: sanitizeAcksByYear((profileRow as { acks?: unknown } | null)?.acks),
    projectEntries: sanitizeProjectEntries(Object.fromEntries(hourRows.map((r) => [r.epicName, { hour: r.hour, remark: r.remark }]))),
    sectionRows: groupSectionRows(rowRows),
    calendar,
  };
}

// ---- sign-off ticks, per year: their own write, so "Save details" can never overwrite one ----

export async function loadAcksByYear(jiraUserId: number, db: Db = prisma): Promise<AcksByYear> {
  const row = await db.workloadAnalysisProfile.findUnique({ where: { jiraUserId }, select: { acks: true } });
  return sanitizeAcksByYear(row?.acks);
}

export async function writeAcks(db: Db, jiraUserId: number, byYear: AcksByYear): Promise<void> {
  await db.workloadAnalysisProfile.upsert({
    where: { jiraUserId },
    create: { jiraUserId, acks: byYear },
    update: { acks: byYear },
  });
}

/** Tick (`ack` set) or untick (null) one signatory for one year; the others are left as they are. */
export async function setAck(db: Db, jiraUserId: number, year: number, role: AckRole, ack: Ack | null): Promise<Acks> {
  const byYear = await loadAcksByYear(jiraUserId, db);
  const next: Acks = { ...(byYear[String(year)] ?? {}) };
  if (ack) next[role] = ack;
  else delete next[role];
  if (Object.keys(next).length > 0) byYear[String(year)] = next;
  else delete byYear[String(year)];
  await writeAcks(db, jiraUserId, byYear);
  return next;
}

/** Drop sign-offs (the form changed after they were given): one year's, or every year's when `year` is "all". */
export async function clearAcks(db: Db, jiraUserId: number, year: number | "all"): Promise<void> {
  const byYear = await loadAcksByYear(jiraUserId, db);
  if (year === "all") {
    if (Object.keys(byYear).length === 0) return;
    await writeAcks(db, jiraUserId, {});
    return;
  }
  if (!byYear[String(year)]) return;
  delete byYear[String(year)];
  await writeAcks(db, jiraUserId, byYear);
}

/** The same, for the content alone (no signatory links): recorded on an acknowledgement. */
export const contentVersion = (c: Parameters<typeof contentFingerprint>[0]): string => createHash("sha256").update(contentFingerprint(c)).digest("hex").slice(0, 20);

/** A short token for the form's current content (see formFingerprint); the same for the same content. */
export const formVersion = (c: Parameters<typeof formFingerprint>[0]): string => createHash("sha256").update(formFingerprint(c)).digest("hex").slice(0, 20);

// ---- the form as it stands, read inside the person lock ----

export type FormState = {
  profile: Profile;
  signatoryUserIds: SignatoryUserIds;
  acks: AcksByYear;
  projectEntries: ProjectEntries;
  sectionRows: SectionRows;
};

/** Everything a sign-off covers for `year`, read one query after another on the locked transaction. */
export async function loadFormState(db: Db, jiraUserId: number, year: number | null): Promise<FormState> {
  const row = await db.workloadAnalysisProfile.findUnique({ where: { jiraUserId } });
  const hours = year === null ? [] : await db.workloadAnalysisProjectHour.findMany({ where: { jiraUserId, year } });
  const rows =
    year === null ? [] : await db.workloadAnalysisRow.findMany({ where: { jiraUserId, year }, orderBy: [{ sectionId: "asc" }, { position: "asc" }] });
  return {
    profile: profileFromRow(row),
    signatoryUserIds: signatoryIdsFromRow(row),
    acks: sanitizeAcksByYear((row as { acks?: unknown } | null)?.acks),
    projectEntries: sanitizeProjectEntries(Object.fromEntries(hours.map((r) => [r.epicName, { hour: r.hour, remark: r.remark }]))),
    sectionRows: groupSectionRows(rows),
  };
}

// ---- the team overview: everyone's saved form for a year in ONE batch, not one query per person ----

export type OverviewData = {
  profiles: Map<number, { profile: Profile; acks: AcksByYear }>;
  rows: Map<number, SectionRows>;
  entries: Map<number, ProjectEntries>;
};

/** First Join and Resign Date of each person who has saved a form (everyone else has neither, so counts as employed). */
export async function loadEmploymentWindows(jiraUserIds: number[]): Promise<Map<number, Pick<Profile, "firstJoin" | "resignDate">>> {
  const out = new Map<number, Pick<Profile, "firstJoin" | "resignDate">>();
  if (jiraUserIds.length === 0) return out;
  const rows = await prisma.workloadAnalysisProfile.findMany({
    where: { jiraUserId: { in: jiraUserIds } },
    select: { jiraUserId: true, firstJoin: true, resignDate: true },
  });
  for (const r of rows) {
    const { firstJoin, resignDate } = profileFromRow(r);
    out.set(r.jiraUserId, { firstJoin, resignDate });
  }
  return out;
}

export async function loadOverviewData(jiraUserIds: number[], year: number): Promise<OverviewData> {
  const out: OverviewData = { profiles: new Map(), rows: new Map(), entries: new Map() };
  if (jiraUserIds.length === 0) return out;
  const [profileRows, rowRows, hourRows] = await prisma.$transaction([
    prisma.workloadAnalysisProfile.findMany({ where: { jiraUserId: { in: jiraUserIds } } }),
    prisma.workloadAnalysisRow.findMany({
      where: { jiraUserId: { in: jiraUserIds }, year },
      orderBy: [{ jiraUserId: "asc" }, { sectionId: "asc" }, { position: "asc" }],
    }),
    prisma.workloadAnalysisProjectHour.findMany({ where: { jiraUserId: { in: jiraUserIds }, year } }),
  ]);
  for (const r of profileRows) {
    out.profiles.set(r.jiraUserId, { profile: profileFromRow(r), acks: sanitizeAcksByYear(r.acks) });
  }
  const rowsByPerson = new Map<number, (WorkloadRowRecord)[]>();
  for (const r of rowRows) (rowsByPerson.get(r.jiraUserId) ?? rowsByPerson.set(r.jiraUserId, []).get(r.jiraUserId)!).push(r);
  for (const [id, list] of rowsByPerson) out.rows.set(id, groupSectionRows(list));
  const hoursByPerson = new Map<number, Record<string, { hour: number | null; remark: string }>>();
  for (const r of hourRows) {
    const m = hoursByPerson.get(r.jiraUserId) ?? hoursByPerson.set(r.jiraUserId, {}).get(r.jiraUserId)!;
    m[r.epicName] = { hour: r.hour, remark: r.remark };
  }
  for (const [id, m] of hoursByPerson) out.entries.set(id, sanitizeProjectEntries(m));
  return out;
}
