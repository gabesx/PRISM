/**
 * Host-only unlock of a sign-in lockout, for ONE account or ONE address. Run on the host with the database credentials in the
 * environment. There is no HTTP endpoint for this and there must not be one.
 *
 *   npx tsx scripts/performance/unlock-sign-in.ts --email someone@example.id --reason "locked out after phone typo, verified in person"
 *   npx tsx scripts/performance/unlock-sign-in.ts --ip 203.0.113.9          --reason "office NAT blocked by a visitor's failed attempts"
 *
 * It asks you to type the account or address back to confirm, at a terminal; there is no --yes. It clears that one counter and
 * writes an audit event (operating-system user, subject, reason, outcome). It cannot clear everything, cannot clear the shared
 * "unidentified" budget, and cannot change a password or an account. See docs/ops/runbook.md ("Unlocking a sign-in lockout").
 */
import { hostname, userInfo } from "node:os";
import { parseArgs, UsageError } from "../../src/lib/cli/args";
import { confirmByTyping, isInteractive } from "../../src/lib/cli/confirm";
import { prisma } from "../../src/lib/db";
import { UnlockError, unlockAccount, unlockAddress } from "../../src/lib/throttleUnlock";

const USAGE = 'Usage: unlock-sign-in.ts (--email <address> | --ip <address>) --reason "<why, at least 10 characters>"';

async function main() {
  const { values } = parseArgs(process.argv.slice(2), { values: ["email", "ip", "reason"] as const });
  if (Boolean(values.email) === Boolean(values.ip)) throw new UsageError("Give exactly one of --email or --ip.");
  if (!values.reason) throw new UsageError("--reason is required.");

  const io = { input: process.stdin, output: process.stdout };
  if (!isInteractive(io)) {
    console.error("Refusing to run without a terminal: unlocking needs a person to confirm it by typing.");
    process.exitCode = 1;
    return;
  }
  const subject = (values.email ?? values.ip)!;
  console.log(values.email ? `Will clear the sign-in failure counter for the ACCOUNT ${subject}.` : `Will clear the sign-in failure counter for the ADDRESS ${subject} (one address, not the shared budget).`);
  console.log(`Reason (goes to the audit log): ${values.reason}`);
  if (!(await confirmByTyping(subject, io))) {
    console.log("Cancelled. Nothing was changed.");
    return;
  }
  const operator = { osUser: userInfo().username, host: hostname() };
  const result = values.email ? await unlockAccount(values.email, operator, values.reason) : await unlockAddress(values.ip!, operator, values.reason);
  console.log(result.cleared ? "Done: the counter was cleared and the unlock was audited." : "Done: there was no counter to clear (the unlock was still audited).");
}

main()
  .catch((error) => {
    if (error instanceof UsageError) {
      console.error(`${error.message}\n${USAGE}`);
      process.exitCode = 2;
    } else if (error instanceof UnlockError) {
      console.error(error.message);
      process.exitCode = 1;
    } else {
      console.error("Unlock failed; nothing was changed.", error instanceof Error ? error.name : "");
      process.exitCode = 1;
    }
  })
  .finally(() => prisma.$disconnect());
