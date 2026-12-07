import type { User } from "@prisma/client";
import { hasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/db";

export function groupLeaveDates(
  rows: { jiraUserId: number; onDate: Date }[]
): Map<number, string[]> {
  const map = new Map<number, string[]>();
  for (const row of rows) {
    const ymd = row.onDate.toISOString().slice(0, 10);
    const list = map.get(row.jiraUserId);
    if (list) list.push(ymd);
    else map.set(row.jiraUserId, [ymd]);
  }
  return map;
}

/** Admins see every leave row. Managers are limited to their §2.4 slice (`null` = unrestricted). */
export function personLeaveVisibleIds(
  actor: Pick<User, "role" | "extraPermissions">,
  resolvedVisibleIds: number[] | null
): number[] | null {
  if (hasPermission(actor, "manage_users")) return null;
  return resolvedVisibleIds;
}

export function jiraUserInLeaveScope(scope: number[] | null, jiraUserId: number): boolean {
  return scope === null || scope.includes(jiraUserId);
}

export async function loadLeaveDatesByUserId(userIds: number[]): Promise<Map<number, string[]>> {
  if (userIds.length === 0) return new Map();
  const rows = await prisma.personLeaveDay.findMany({
    where: { jiraUserId: { in: userIds } },
    select: { jiraUserId: true, onDate: true },
  });
  return groupLeaveDates(rows);
}

export async function loadLeaveDaysInRange(
  userIds: number[],
  startDate: string,
  endDate: string
): Promise<{ jiraUserId: number; onDate: string; reason: string }[]> {
  if (userIds.length === 0) return [];
  const rows = await prisma.personLeaveDay.findMany({
    where: {
      jiraUserId: { in: userIds },
      onDate: {
        gte: new Date(`${startDate}T00:00:00.000Z`),
        lte: new Date(`${endDate}T00:00:00.000Z`),
      },
    },
    select: { jiraUserId: true, onDate: true, reason: true },
  });
  return rows.map((row) => ({
    jiraUserId: row.jiraUserId,
    onDate: row.onDate.toISOString().slice(0, 10),
    reason: row.reason,
  }));
}
