import { Prisma, type User } from "@prisma/client";
import { prisma, syncDb } from "@/lib/db";
import { isValidDateStr } from "@/lib/performance/dates";
import { hasPermission } from "@/lib/permissions";
import { getSetting, setSetting } from "@/lib/settings";

export const ACTIVITY_ENABLED_KEY = "activity_log.enabled";
export const ACTIVITY_RETENTION_DAYS = 90;
const PRUNE_CHUNK = 10_000;
export const ACTIVITY_DAILY_ROW_CAP = 2000;
const VIEW_AUDIT_WINDOW_MS = 60 * 60_000;
const TIMELINE_LIMIT = 500;
const WIB_OFFSET = "+07:00";
const DAY_MS = 86_400_000;

export type ActivityVisit = {
  route: string;
  targetJiraUserId: number | null;
  enteredAt: Date;
  durationMs: number;
};

export function canRecordActivity(user: Pick<User, "role" | "extraPermissions" | "mustChangePassword">): boolean {
  return hasPermission(user, "access_performance") && !user.mustChangePassword;
}

export async function remainingDailyRows(userId: number, now: Date = new Date()): Promise<number> {
  const used = await prisma.userActivity.count({
    where: { userId, createdAt: { gte: new Date(now.getTime() - DAY_MS) } },
  });
  return Math.max(0, ACTIVITY_DAILY_ROW_CAP - used);
}

export async function isActivityLogEnabled(): Promise<boolean> {
  return (await getSetting(ACTIVITY_ENABLED_KEY)) === true;
}

export async function setActivityLogEnabled(actor: Pick<User, "id">, enabled: boolean): Promise<void> {
  await setSetting(ACTIVITY_ENABLED_KEY, enabled);
  await prisma.auditLog.create({
    data: { userId: actor.id, action: "activity.setting_updated", details: JSON.stringify({ enabled }) },
  });
}

export async function recordVisits(userId: number, sessionId: string, visits: ActivityVisit[]): Promise<number> {
  if (visits.length === 0) return 0;
  const { count } = await prisma.userActivity.createMany({
    data: visits.map((v) => ({ userId, sessionId, ...v })),
  });
  return count;
}

export async function pruneUserActivity(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - ACTIVITY_RETENTION_DAYS * DAY_MS);
  let total = 0;
  for (;;) {
    const deleted = await syncDb().$executeRaw`
      DELETE FROM user_activity
      WHERE id IN (SELECT id FROM user_activity WHERE created_at < ${cutoff} ORDER BY id LIMIT ${PRUNE_CHUNK})
    `;
    total += deleted;
    if (deleted < PRUNE_CHUNK) return total;
  }
}

export type ActivityQuery = { userId: number | null; from: string; to: string };

export function normalizeActivityRange(from: string | undefined, to: string | undefined, today: string): { from: string; to: string } {
  const shift = (ymd: string, days: number) =>
    new Date(new Date(`${ymd}T00:00:00Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10);
  const end = to && isValidDateStr(to) && to <= today ? to : today;
  const earliest = shift(end, -(ACTIVITY_RETENTION_DAYS - 1));
  const start = from && isValidDateStr(from) && from <= end ? from : shift(end, -6);
  return { from: start < earliest ? earliest : start, to: end };
}

export function activityRange(from: string, to: string): { start: Date; end: Date } {
  return {
    start: new Date(`${from}T00:00:00${WIB_OFFSET}`),
    end: new Date(new Date(`${to}T00:00:00${WIB_OFFSET}`).getTime() + DAY_MS),
  };
}

export function scopedUserId(actor: Pick<User, "id" | "role">, requested: number | null): number | null {
  return actor.role === "admin" ? requested : actor.id;
}

export async function loadActivityView(actor: Pick<User, "id" | "role">, query: ActivityQuery, now: Date = new Date()) {
  const userId = scopedUserId(actor, query.userId);
  const { start, end } = activityRange(query.from, query.to);
  const where = { createdAt: { gte: start, lt: end }, ...(userId === null ? {} : { userId }) };

  const [timeline, pages] = await Promise.all([
    userId === null
      ? Promise.resolve([])
      : prisma.userActivity.findMany({
          where,
          orderBy: { enteredAt: "desc" },
          take: TIMELINE_LIMIT,
          select: { id: true, sessionId: true, route: true, targetJiraUserId: true, enteredAt: true, durationMs: true },
        }),
    prisma.$queryRaw<Array<{ route: string; visits: bigint; total_ms: bigint; users: bigint }>>`
      SELECT route, COUNT(*) AS visits, COALESCE(SUM(duration_ms), 0) AS total_ms, COUNT(DISTINCT user_id) AS users
      FROM user_activity
      WHERE created_at >= ${start} AND created_at < ${end}
      ${userId === null ? Prisma.empty : Prisma.sql`AND user_id = ${userId}`}
      GROUP BY route
    `,
  ]);

  if (userId !== null && userId !== actor.id) await recordAdminView(actor, userId, now);

  return {
    userId,
    timeline,
    pages: pages
      .map((p) => ({ route: p.route, visits: Number(p.visits), totalMs: Number(p.total_ms), users: Number(p.users) }))
      .sort((a, b) => b.visits - a.visits || b.totalMs - a.totalMs),
  };
}

async function recordAdminView(actor: Pick<User, "id">, targetUserId: number, now: Date): Promise<void> {
  const details = JSON.stringify({ targetUserId });
  const recent = await prisma.auditLog.findFirst({
    where: {
      userId: actor.id,
      action: "activity.view",
      details,
      createdAt: { gte: new Date(now.getTime() - VIEW_AUDIT_WINDOW_MS) },
    },
    select: { id: true },
  });
  if (recent) return;
  await prisma.auditLog.create({ data: { userId: actor.id, action: "activity.view", details } });
}
