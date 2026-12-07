/**
 * Break-glass recovery for an administrator who cannot sign in. Run on the host, in a terminal, with the database credentials in
 * the environment (the same ones the app uses). There is no HTTP endpoint for this and there must not be one.
 *
 *   npx tsx scripts/performance/reset-admin-password.ts --email admin@example.id
 *
 * It shows what it is about to do and asks you to TYPE the account's email back to confirm (there is no --yes and it will not
 * run from a pipe or a script). It then sets a one-time temporary password from the operating system's CSPRNG, prints it ONCE to
 * this terminal, forces a change at next sign-in, ends the account's sessions and clears its lockout counter. The password is
 * never taken from, or written to, a command-line argument, a log, or the audit trail; it will not be printed if stdout is not a
 * terminal (so it cannot be captured by a log collector or `> file`). Every attempt, including refusals and a cancelled
 * confirmation, is audited with the operating-system user. It only resets an ACTIVE administrator; it does not reactivate
 * accounts, change roles, or enable sign-in methods. Procedure: docs/ops/runbook.md ("Recovering a locked-out administrator").
 */
import { hostname, userInfo } from "node:os";
import { parseArgs, UsageError } from "../../src/lib/cli/args";
import { confirmByTyping, isInteractive } from "../../src/lib/cli/confirm";
import { inspectRecoveryTarget, RecoveryError, recordRecoveryAttempt, resetAdminPassword } from "../../src/lib/adminRecovery";
import { effectivePasswordEnabled, passwordLoginForced, readAuthConfig } from "../../src/lib/config/authConfig";
import { prisma } from "../../src/lib/db";

const USAGE = "Usage: reset-admin-password.ts --email <administrator email>";

async function main() {
  const { values } = parseArgs(process.argv.slice(2), { values: ["email"] as const });
  if (!values.email) throw new UsageError("--email is required.");
  const email = values.email;

  const io = { input: process.stdin, output: process.stdout };
  if (!isInteractive(io)) {
    console.error("Refusing to run without a terminal: the temporary password is shown once, to a person, and must not be captured by a pipe or a log.");
    process.exitCode = 1;
    return;
  }
  const operator = { osUser: userInfo().username, host: hostname() };

  let target;
  try {
    target = await inspectRecoveryTarget(email);
  } catch (error) {
    if (error instanceof RecoveryError) await recordRecoveryAttempt(`refused_${error.code}`, email, operator).catch(() => {});
    throw error;
  }

  console.log(`Administrator #${target.id} (${target.email}).`);
  console.log("This will: set a new one-time temporary password, force a password change at next sign-in,");
  console.log("end every session of this account, clear its sign-in lockout, and write an audit event naming you.");
  if (!(await confirmByTyping(target.email, io))) {
    await recordRecoveryAttempt("aborted_by_operator", email, operator, target.id).catch(() => {});
    console.log("Cancelled. Nothing was changed.");
    return;
  }

  const passwordSignIn = effectivePasswordEnabled(await readAuthConfig());
  const result = await resetAdminPassword(email, operator);
  console.log("");
  console.log(`Done. Administrator #${result.userId} (${result.email}): password reset, sessions ended, change forced at next sign-in.`);
  console.log("");
  console.log(`  Temporary password (shown once, here only):  ${result.temporaryPassword}`);
  console.log("");
  if (!passwordSignIn) {
    console.log("NOTE: email/password sign-in is currently switched OFF in settings, so this password cannot be used yet.");
    console.log("Set AUTH_FORCE_PASSWORD_LOGIN=1 in the web container's environment and restart web only (see docs/ops/runbook.md).");
  } else if (passwordLoginForced()) {
    console.log("AUTH_FORCE_PASSWORD_LOGIN=1 is set: remove it and restart web once the account is back in use.");
  }
}

main()
  .catch((error) => {
    if (error instanceof UsageError) {
      console.error(`${error.message}\n${USAGE}`);
      process.exitCode = 2;
    } else if (error instanceof RecoveryError) {
      console.error(error.message);
      process.exitCode = 1;
    } else {
      console.error("Recovery failed; nothing was changed.", error instanceof Error ? error.name : "");
      process.exitCode = 1;
    }
  })
  .finally(() => prisma.$disconnect());
