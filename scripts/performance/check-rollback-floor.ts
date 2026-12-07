/**
 * Rollback pre-flight: what does going back to an older build mean for this installation?
 *
 * Two boundaries (see src/lib/rollbackAssessment.ts):
 *
 * 1. The FLOOR. Builds from before the auth foundation read users.password_hash as a string. A NULL there (an SSO-only or
 *    pending account) makes the old login and change-password routes throw. Exit code 1 when any exist: do not roll back past it.
 * 2. The SESSION boundary. Builds from before server-side sessions ignore user_sessions, so they no longer enforce
 *    per-session revocation or the idle timeout. That is a controlled operational decision: this prints exactly what is being
 *    given up and exits 3 until you acknowledge it with --accept-session-boundary.
 *
 * Read-only. Never changes anything; the SQL it suggests is for the operator to run deliberately.
 *
 *   npx tsx scripts/performance/check-rollback-floor.ts
 *   npx tsx scripts/performance/check-rollback-floor.ts --accept-session-boundary
 */
import { PrismaClient } from "@prisma/client";
import { assessRollback } from "../../src/lib/rollbackAssessment";

const prisma = new PrismaClient();
const accepted = process.argv.includes("--accept-session-boundary");
const DAY = 24 * 60 * 60 * 1000;

async function main() {
  const rows = await prisma.user.findMany({
    where: { passwordHash: null },
    select: { id: true, email: true, status: true, isActive: true },
    orderBy: { id: "asc" },
  });

  const now = new Date();
  const idleRow = await prisma.setting.findUnique({ where: { key: "session.idle_minutes" } });
  const idleMinutes = Number(idleRow ? JSON.parse(idleRow.value) : 0) || 0;
  const absRow = await prisma.setting.findUnique({ where: { key: "session.absolute_minutes" } });
  const absoluteMinutes = Number(absRow ? JSON.parse(absRow.value) : 10080) || 10080;
  const cookieHorizon = new Date(now.getTime() - Math.max(absoluteMinutes * 60_000, 30 * DAY));
  const passwordRow = await prisma.setting.findUnique({ where: { key: "auth.password_enabled" } });
  const passwordSignInOff = passwordRow ? JSON.parse(passwordRow.value) === false : false;
  const [googleIdentities, liveSessions, revokedButUnexpiredSessions] = await Promise.all([
    prisma.userIdentity.count({ where: { provider: "google" } }),
    prisma.userSession.count({ where: { revokedAt: null, createdAt: { gt: new Date(now.getTime() - absoluteMinutes * 60_000) } } }),
    prisma.userSession.count({ where: { revokedAt: { not: null }, createdAt: { gt: cookieHorizon } } }),
  ]);

  const assessment = assessRollback({ passwordlessAccounts: rows.length, idleMinutes, revokedButUnexpiredSessions, liveSessions, googleIdentities, passwordSignInOff });

  if (!assessment.floorOk) {
    console.log(`BLOCKED: ${rows.length} account(s) have no password hash. A pre-foundation build cannot handle them:`);
    for (const r of rows) console.log(`  #${r.id} ${r.email} (status ${r.status}${r.isActive ? "" : ", inactive"})`);
    console.log("Roll back to the foundation build or newer instead, or deactivate these accounts first.");
    process.exitCode = 1;
    return;
  }
  console.log("Floor: no account has a NULL password hash.");
  console.log("");
  console.log("Session boundary: going back past server-side sessions is a controlled decision. It means:");
  for (const c of assessment.consequences) console.log(`  - ${c}`);
  console.log("Before doing it:");
  for (const a of assessment.actions) console.log(`  * ${a}`);
  if (!accepted) {
    console.log("");
    console.log("Not acknowledged. Re-run with --accept-session-boundary once someone has accepted the above.");
    process.exitCode = 3;
  } else {
    console.log("");
    console.log("Acknowledged (--accept-session-boundary).");
  }
}

main().finally(() => prisma.$disconnect());
