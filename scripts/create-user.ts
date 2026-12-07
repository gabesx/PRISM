/**
 * Creates an account (there is no User Management page). Run on the host with the app's database credentials in the environment:
 *
 *   npm run user:create -- --email jane@example.com --name "Jane Doe" [--admin]
 *
 * Prints a one-time temporary password to the terminal; the person must change it at first sign-in. Every account may use PRISM;
 * --admin also lets the account administer the integration and the application settings.
 */
import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { parseArgs, UsageError } from "../src/lib/cli/args";
import { prisma } from "../src/lib/db";

async function main() {
  const { values, flags } = parseArgs(process.argv.slice(2), { values: ["email", "name"] as const, flags: ["admin"] as const });
  if (!values.email || !values.name) throw new UsageError("--email and --name are required.");
  const email = values.email.trim().toLowerCase();
  const password = randomBytes(12).toString("base64url");
  const user = await prisma.user.create({
    data: { name: values.name.trim(), email, role: flags.has("admin") ? "admin" : "user", passwordHash: await bcrypt.hash(password, 10), mustChangePassword: true },
  });
  console.log(`Created #${user.id} ${user.email} (${user.role}). Temporary password (shown once): ${password}`);
}

main()
  .catch((e) => {
    console.error(e instanceof UsageError ? `${e.message}\nUsage: user:create --email <email> --name <name> [--admin]` : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
