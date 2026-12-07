/**
 * Release check: are the sign-in and QA rate limits shared across server instances, or only counted per instance?
 * Prints names, counts and verdicts, never a URL or token.
 *
 *   npx tsx scripts/release/check-rate-limit.ts config
 *       Which store this environment would use, and one real round trip to it. Run it with the same variables the
 *       deployment has (for example after `vercel env pull`, then delete that file).
 *   npx tsx scripts/release/check-rate-limit.ts processes
 *       Two separate OS processes count the same key. With Redis the second continues the first's count.
 *   npx tsx scripts/release/check-rate-limit.ts instances --a <base-url> --b <base-url> --confirm <host-a>,<host-b>
 *       Over HTTP against two running app instances: six wrong sign-ins for a throwaway email, alternating between
 *       them. Shared limits refuse the sixth (429); per-instance limits refuse nothing. --confirm must name both hosts
 *       exactly: it is how you say you are allowed to send them traffic. It leaves counters for a made-up email and for
 *       your IP that expire on their own within 15 minutes.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

const [cmd = "", ...rest] = process.argv.slice(2);
const flag = (name: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};
const say = (ok: boolean | null, text: string) => console.log(`${ok === null ? "INFO" : ok ? "PASS" : "FAIL"}  ${text}`);

const ENV_NAMES = ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_URL", "KV_REST_API_TOKEN"];

async function config(): Promise<boolean> {
  const present = ENV_NAMES.filter((n) => !!process.env[n]);
  say(null, `variables present (names only): ${present.length ? present.join(", ") : "none"}`);
  const { rateLimitBackend, hitRateLimit, clearRateLimit } = await import("@/lib/rateLimit");
  const backend = rateLimitBackend();
  say(backend === "redis", `the limiter would count in: ${backend}${backend === "memory" ? " (per server instance, NOT shared)" : ""}`);
  if (backend !== "redis") return false;
  const warnings: string[] = [];
  const realWarn = console.warn;
  console.warn = (...a: unknown[]) => void warnings.push(String(a[0]));
  const key = `release-check:${randomBytes(6).toString("hex")}`;
  const t = Date.now();
  const first = await hitRateLimit(key, 5, 60);
  const second = await hitRateLimit(key, 5, 60);
  await clearRateLimit(key);
  console.warn = realWarn;
  const failedOver = warnings.some((w) => /Redis failed/.test(w));
  say(!failedOver, failedOver ? "Redis calls FAILED and the limiter fell back to memory (check the URL, the token and network access)" : `round trip works: counts ${first.count} then ${second.count} in ${Date.now() - t} ms, key cleaned up`);
  return !failedOver && first.count === 1 && second.count === 2;
}

async function hitMode(): Promise<void> {
  const { rateLimitBackend, hitRateLimit } = await import("@/lib/rateLimit");
  const key = rest[0];
  const n = Number(rest[1]);
  const counts: number[] = [];
  for (let i = 0; i < n; i++) counts.push((await hitRateLimit(key, 1000, 60)).count);
  console.log(JSON.stringify({ backend: rateLimitBackend(), counts }));
}

function processes(): boolean {
  const key = `release-check:${randomBytes(6).toString("hex")}`;
  const run = () => {
    const r = spawnSync(process.execPath, ["--import", "tsx", process.argv[1], "hit", key, "3"], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`child failed: ${r.stderr.slice(0, 300)}`);
    return JSON.parse(r.stdout.trim().split("\n").pop()!) as { backend: string; counts: number[] };
  };
  const a = run();
  const b = run();
  say(null, `process A counted ${a.counts.join(",")} in ${a.backend}; process B counted ${b.counts.join(",")} in ${b.backend}`);
  const shared = b.counts[0] === 4;
  say(shared, shared ? "shared: the second process continued the first process's count" : "NOT shared: each process counted from 1");
  return shared;
}

async function instances(): Promise<boolean> {
  const a = flag("a");
  const b = flag("b");
  const confirm = (flag("confirm") ?? "").split(",").map((s) => s.trim());
  if (!a || !b) throw new Error("--a and --b are required");
  const hosts = [new URL(a).host, new URL(b).host];
  if (hosts.some((h) => !confirm.includes(h))) throw new Error(`--confirm must name both hosts exactly (${hosts.join(",")}); this sends sign-in attempts to them.`);
  const email = `ratelimit-check-${randomBytes(5).toString("hex")}@release-check.invalid`;
  const statuses: number[] = [];
  for (let i = 0; i < 6; i++) {
    const base = i % 2 === 0 ? a : b;
    const res = await fetch(new URL("/api/auth/login", base), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "wrong-password-for-release-check" }) });
    statuses.push(res.status);
  }
  say(null, `statuses, alternating A,B,A,B,A,B: ${statuses.join(" ")}`);
  const shared = statuses.slice(0, 5).every((s) => s === 401) && statuses[5] === 429;
  const perInstance = statuses.every((s) => s === 401);
  say(shared, shared ? "shared: the sixth attempt overall was refused although neither instance had seen more than three" : perInstance ? "NOT shared: no attempt was refused, each instance counts on its own (or the limit is not reached)" : "unexpected answers; the instances may be misconfigured or unreachable");
  return shared;
}

(async () => {
  if (cmd === "hit") return hitMode();
  const ok = cmd === "config" ? await config() : cmd === "processes" ? processes() : cmd === "instances" ? await instances() : (console.log("usage: config | processes | instances --a URL --b URL --confirm HOST,HOST"), false);
  process.exit(ok ? 0 : 1);
})().catch((e) => {
  console.error(`FAIL  ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
