/**
 * Validate the trusted-proxy configuration against a REAL request. Read-only. Run on the host.
 *
 * The sign-in abuse limits are charged to the client address the app resolves from X-Forwarded-For using TRUSTED_PROXY_HOPS
 * (docs/ops/runbook.md has the documented proxy chain). To check that the setting matches reality:
 *   1. From a device whose public address you know (a phone on mobile data), try ONE wrong sign-in on the live site.
 *   2. Run:   npx tsx scripts/performance/check-client-ip.ts --address <that device's public address>
 *      It prints the counter key for that address and whether the database has a counter for it. If it does, the app is
 *      charging that device's own address: the configuration is right. If it does not, but there is a counter for something
 *      else (see --list-recent), the app is charging the wrong hop.
 *
 *   npx tsx scripts/performance/check-client-ip.ts --header "203.0.113.9, 10.0.0.2"   what a captured header resolves to
 */
import { parseArgs, UsageError } from "../../src/lib/cli/args";
import { clientIp, normalizeIp, trustedProxyHops, UNIDENTIFIED } from "../../src/lib/clientIp";
import { throttleKeyHash } from "../../src/lib/authThrottle";
import { prisma } from "../../src/lib/db";

const isPrivate = (id: string) => /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|f[cd][0-9a-f]{2}:|0000:0000:0000:0000)/.test(id) || id === "::1";

async function main() {
  const { values } = parseArgs(process.argv.slice(2), { values: ["address", "header"] as const });
  if (Boolean(values.address) === Boolean(values.header)) throw new UsageError("Give exactly one of --address or --header.");
  console.log(`TRUSTED_PROXY_HOPS resolves to ${trustedProxyHops()} (set it to the number of YOUR proxies that append to X-Forwarded-For).`);
  if (values.header !== undefined) {
    const id = clientIp({ headers: new Headers({ "x-forwarded-for": values.header }) });
    console.log(`Header "${values.header}" resolves to: ${id}`);
    if (id === UNIDENTIFIED) console.log("WARNING: that is the shared 'unidentified' budget. The header does not have the number of hops configured, or is not an address.");
    else if (isPrivate(id)) console.log("WARNING: that is a private/loopback address, i.e. probably one of your own proxies. TRUSTED_PROXY_HOPS is probably one too low: every user would share one budget.");
    return;
  }
  const bucket = normalizeIp(values.address!);
  if (!bucket) throw new UsageError("That is not a valid IP address.");
  const row = await prisma.authThrottle.findUnique({ where: { keyHash: throttleKeyHash("login:ip", bucket) } });
  console.log(`Counter key for ${bucket}: ${throttleKeyHash("login:ip", bucket).slice(0, 16)}…`);
  console.log(row ? `FOUND: ${row.count} attempt(s) in the window that began ${row.windowStart.toISOString()}. The app is charging this device's own address.` : "NOT FOUND: no counter for that address. Either no attempt was made from it within the window, or the app is charging a different hop (TRUSTED_PROXY_HOPS).");
}

main()
  .catch((error) => {
    if (error instanceof UsageError) console.error(error.message);
    else console.error("Check failed.", error instanceof Error ? error.name : "");
    process.exitCode = error instanceof UsageError ? 2 : 1;
  })
  .finally(() => prisma.$disconnect());
