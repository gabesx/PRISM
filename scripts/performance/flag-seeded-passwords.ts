/**
 * Flag every account still using the seeded `password123` so it is forced
 * through a password change at next sign-in.
 *
 * The schema migration could only set a column default, which applies to new
 * rows — existing accounts created by an earlier `db:seed` kept
 * must_change_password = false, i.e. exactly the accounts most worth flagging
 * were the ones left alone. bcrypt lets us identify them precisely rather than
 * guessing from the email pattern.
 *
 * Read-only unless --apply is passed.
 *
 *   npx tsx scripts/performance/flag-seeded-passwords.ts          # report
 *   npx tsx scripts/performance/flag-seeded-passwords.ts --apply  # flag them
 */
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const SEEDED_PASSWORD = "password123";
const prisma = new PrismaClient();

async function main() {
  const apply = process.argv.includes("--apply");
  const users = await prisma.user.findMany({
    select: { id: true, email: true, role: true, passwordHash: true, mustChangePassword: true },
  });

  const seeded: Array<{ id: number; email: string; role: string; alreadyFlagged: boolean }> = [];
  for (const u of users) {
    // no password (SSO-only / pending account) cannot be the seeded one
    if (u.passwordHash && (await bcrypt.compare(SEEDED_PASSWORD, u.passwordHash))) {
      seeded.push({
        id: u.id,
        email: u.email,
        role: u.role,
        alreadyFlagged: u.mustChangePassword,
      });
    }
  }

  if (seeded.length === 0) {
    console.log(`No account is using the seeded password. Checked ${users.length}.`);
    return;
  }

  console.log(`Accounts still using "${SEEDED_PASSWORD}" (${seeded.length} of ${users.length}):`);
  for (const s of seeded) {
    console.log(`  ${s.email.padEnd(32)} ${s.role.padEnd(11)}${s.alreadyFlagged ? "already flagged" : ""}`);
  }

  const toFlag = seeded.filter((s) => !s.alreadyFlagged).map((s) => s.id);
  if (!apply) {
    console.log(`\nDry run. Re-run with --apply to flag ${toFlag.length} account(s).`);
    return;
  }
  if (toFlag.length === 0) {
    console.log("\nAll already flagged — nothing to do.");
    return;
  }

  // Bumping sessionVersion signs these accounts out everywhere too: a seeded
  // password is public knowledge, so any live session on one is untrusted.
  const { count } = await prisma.user.updateMany({
    where: { id: { in: toFlag } },
    data: { mustChangePassword: true, sessionVersion: { increment: 1 } },
  });
  console.log(`\nFlagged ${count} account(s); their existing sessions are now invalid.`);
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
