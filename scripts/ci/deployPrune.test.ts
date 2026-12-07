import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * docker/deploy.sh and its daemon-wide `docker image prune -f`.
 *
 * The REAL deploy.sh is run end to end in a throwaway sandbox: its own git repo with a local bare "origin", a fake $HOME, stub backup and
 * health-check scripts, and an exported bash function named `docker` (a function takes precedence over the binary on PATH, even though
 * deploy.sh resets PATH). The stub records every docker call and answers the few the script makes. Nothing here can reach the real Docker
 * daemon, the database, Google Drive or the network; any docker call the stub does not know is logged as UNSTUBBED and fails the test.
 */
const REPO = process.cwd();
let root: string, work: string, home: string, logFile: string, pathLog: string, nvmBin: string;
const SANITIZED_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"; // what deploy.sh resets PATH to

const sh = (cmd: string, cwd: string) => {
  const r = spawnSync("bash", ["-c", cmd], { cwd, encoding: "utf8" });
  expect(r.status, `${cmd}\n${r.stderr}`).toBe(0);
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "deploy-sandbox-"));
  work = join(root, "work");
  home = join(root, "home");
  logFile = join(root, "calls.log");
  pathLog = join(root, "npx-path.log");
  // node and npx exactly where nvm puts them: a versioned directory that is NOT on deploy.sh's fixed PATH. Both are real executables (no bash functions): node is
  // the real node binary, npx is a node script with an `#!/usr/bin/env node` shebang, so it only runs if the helper's PATH lets `env` find node. It records the
  // PATH it was given, then answers like the release CLI (PRESERVE_TAG on preserve); RELEASE_FAIL=<command> makes that command exit 1.
  nvmBin = join(home, ".nvm/versions/node/v99.0.0/bin");
  mkdirSync(nvmBin, { recursive: true });
  symlinkSync(process.execPath, join(nvmBin, "node"));
  writeFileSync(
    join(nvmBin, "npx"),
    String.raw`#!/usr/bin/env node
const fs = require("fs");
const a = process.argv.slice(2);
fs.appendFileSync(process.env.PATH_LOG, process.env.PATH + "\n");
if (a.slice(0, 3).join(" ") !== "--no-install tsx scripts/release/images.ts") { fs.appendFileSync(process.env.CALLS, "UNSTUBBED npx " + a.join(" ") + "\n"); process.exit(99); }
const cmd = a.slice(3);
fs.appendFileSync(process.env.CALLS, "release " + cmd.join(" ") + "\n");
if (process.env.RELEASE_FAIL === cmd[0]) { console.error("stub: " + cmd[0] + " failed"); process.exit(1); }
if (cmd[0] === "preserve" && cmd.length === 1) console.log("PRESERVE_TAG=release-abc1234-20261115-0123456789ab");
if (cmd[0] === "preserve" && cmd.length === 2) console.log("WOULD CREATE performance-web:release-abc1234-20261115-0123456789ab");
`,
  );
  chmodSync(join(nvmBin, "npx"), 0o755);
  mkdirSync(join(work, "node_modules/.bin"), { recursive: true });
  writeFileSync(join(work, "node_modules/.bin/tsx"), "#!/bin/sh\n"); // presence only: the fake npx never runs it
  chmodSync(join(work, "node_modules/.bin/tsx"), 0o755);
  writeFileSync(join(work, ".gitignore"), "node_modules\n");
  mkdirSync(join(work, "docker/lib"), { recursive: true });
  mkdirSync(join(work, "prisma/migrations/20260101000000_init"), { recursive: true });
  mkdirSync(join(home, ".local/share/performance"), { recursive: true });
  copyFileSync(join(REPO, "docker/deploy.sh"), join(work, "docker/deploy.sh"));
  copyFileSync(join(REPO, "docker/lib/destructive-sql.sh"), join(work, "docker/lib/destructive-sql.sh"));
  writeFileSync(join(work, "docker/health-check.sh"), '#!/bin/bash\necho "HEALTHY: all checks passed (stub)"\nexit ${HEALTH_RC:-0}\n');
  writeFileSync(join(work, "docker/backup.sh"), '#!/bin/bash\necho "backup stub"\n');
  writeFileSync(join(work, "docker/Dockerfile.web"), "FROM scratch\n");
  writeFileSync(join(work, "docker/docker-compose.yml"), "services: {}\n");
  writeFileSync(join(work, "prisma/migrations/20260101000000_init/migration.sql"), "select 1;\n");
  writeFileSync(join(work, ".env.production.local"), "");
  writeFileSync(join(home, ".local/share/performance/backup.sh"), '#!/bin/bash\necho "backup stub (home)"\n');
  for (const f of ["docker/deploy.sh", "docker/health-check.sh", "docker/backup.sh"]) chmodSync(join(work, f), 0o755);
  chmodSync(join(home, ".local/share/performance/backup.sh"), 0o755);
  sh("git init --bare -q origin.git", root);
  sh("git -c init.defaultBranch=main init -q work", root);
  sh("git add -A && git -c user.name=t -c user.email=t@t commit -q -m sandbox && git remote add origin ../origin.git && git push -q origin main", work);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const STUB = String.raw`
docker() {
  echo "docker $*" >> "$CALLS"
  case "$*" in
    *"_prisma_migrations where finished_at is null"*) return 0 ;;
    *"_prisma_migrations where finished_at is not null"*) echo 20260101000000_init; return 0 ;;
    "exec performance-db-1 df -Pk /var/lib/postgresql/data") echo "Filesystem 1024-blocks Used Available Capacity Mounted on"; echo "/dev/x 99999999 1 $DF_KB 1% /var/lib/postgresql/data"; return 0 ;;
    "image inspect performance-web:local") return 0 ;;
    "tag "*) return 0 ;;
    "image prune -f") echo "Total reclaimed space: 0B"; return 0 ;;
    "build "*) return 0 ;;
    "compose "*) return 0 ;;
  esac
  echo "UNSTUBBED docker $*" >> "$CALLS"
  return 99
}
export -f docker
cd "$WORK" && bash docker/deploy.sh "$@"
`;

function run(args: string[], env: Record<string, string> = {}, dfKb = 40_000_000) {
  if (existsSync(logFile)) rmSync(logFile);
  if (existsSync(pathLog)) rmSync(pathLog);
  const r = spawnSync("/bin/bash", ["-c", STUB, "_", ...args], {
    encoding: "utf8",
    timeout: 60_000,
    // Deliberately minimal: nothing from the real environment (credentials, DOCKER_HOST, ...) reaches the sandbox. NODE_ENV is only here because Next's ProcessEnv typing requires it.
    // PATH is the CALLER's PATH (nvm first, like an interactive shell); deploy.sh resets it for itself and must still find node/npx from it.
    env: { NODE_ENV: "test", PATH: `${nvmBin}:${process.env.PATH ?? ""}`, HOME: home, WORK: work, CALLS: logFile, PATH_LOG: pathLog, DF_KB: String(dfKb), RELEASE_FAIL: "", ...env },
  });
  const calls = existsSync(logFile) ? readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => l.replace(/^docker /, "")) : []; // lines are the docker arguments
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls };
}
const releaseCalls = (calls: string[]) => calls.filter((c) => c.startsWith("release "));
const prunes = (calls: string[]) => calls.filter((c) => c === "image prune -f");

describe("deploy.sh: the sandbox itself cannot touch anything real", () => {
  it("every docker call the script makes is one the stub knows", () => {
    const r = run([]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.calls.filter((c) => c.startsWith("UNSTUBBED"))).toEqual([]);
    expect(r.calls.length).toBeGreaterThan(5); // the stub really answered (a bypassed stub would leave an empty log)
  });
});

describe("deploy.sh: default behaviour is unchanged", () => {
  it("prunes exactly once, between tagging :previous and the free-space check, and then builds, migrates and recreates", () => {
    const r = run([]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(prunes(r.calls)).toHaveLength(1);
    const idx = (needle: string) => r.calls.findIndex((c) => c.startsWith(needle));
    expect(idx("tag performance-web:local performance-web:previous")).toBeGreaterThan(-1);
    expect(idx("tag ")).toBeLessThan(idx("image prune"));
    expect(idx("image prune")).toBeLessThan(idx("exec performance-db-1 df"));
    expect(idx("exec performance-db-1 df")).toBeLessThan(idx("build "));
    expect(r.calls.filter((c) => c.startsWith("build "))).toHaveLength(2);
    expect(r.calls.some((c) => c.includes("run --rm migrate"))).toBe(true);
    expect(r.calls.some((c) => c.includes("up -d --force-recreate --no-deps web cron"))).toBe(true);
    expect(r.stdout).toContain("Deployed");
  });
});

describe("deploy.sh: release image retention", () => {
  const idx = (calls: string[], needle: string) => calls.findIndex((c) => c.startsWith(needle));
  it("preserves the running image BEFORE the backup-side mutations, tag :previous, any prune, and the build", () => {
    const r = run([]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.calls[idx(r.calls, "release preserve")]).toBe("release preserve"); // a real preserve, not a dry run
    expect(idx(r.calls, "release preserve")).toBeLessThan(idx(r.calls, "tag performance-web:local performance-web:previous"));
    expect(idx(r.calls, "release preserve")).toBeLessThan(idx(r.calls, "build "));
    expect(idx(r.calls, "release preserve")).toBeLessThan(idx(r.calls, "image prune"));
    expect(r.stdout).toMatch(/PRESERVE_TAG=release-abc1234-20261115-0123456789ab/);
  });
  it("is fail-closed: if preserving fails nothing is backed up, tagged, pruned, built, migrated or recreated", () => {
    const r = run([], { RELEASE_FAIL: "preserve" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/could not preserve the running production image.*nothing was changed/);
    expect(r.stdout).not.toMatch(/==> backup/);
    expect(r.calls.some((c) => /^(tag|build|image prune|compose)/.test(c))).toBe(false);
    expect(releaseCalls(r.calls)).toEqual(["release preserve"]);
  });
  it("labels both images with the commit being built", () => {
    const r = run([]);
    const builds = r.calls.filter((c) => c.startsWith("build "));
    expect(builds).toHaveLength(2);
    for (const b of builds) expect(b).toMatch(/--label org\.opencontainers\.image\.revision=[0-9a-f]{40} /);
  });
  it("records the new release as deployed (never verified) after a healthy deploy, pointing at the preserved rollback tag, and tells the owner how to verify", () => {
    const r = run([]);
    expect(r.status).toBe(0);
    const rec = releaseCalls(r.calls).filter((c) => c.startsWith("release record"));
    expect(rec).toHaveLength(1);
    expect(rec[0]).toMatch(/^release record --status deployed --sha [0-9a-f]{40} --previous-tag release-abc1234-20261115-0123456789ab$/);
    expect(releaseCalls(r.calls).some((c) => /verify|--yes-verified|retain|cleanup/.test(c))).toBe(false); // deploy.sh never verifies, retains or cleans
    expect(idx(r.calls, "release record")).toBeGreaterThan(idx(r.calls, "compose"));
    expect(r.stdout).toMatch(/Preserved rollback image: performance-web:release-abc1234-20261115-0123456789ab/);
  });
  it("records a FAILED release when the health check fails, keeps the exit code, and still prints the rollback", () => {
    const r = run([], { HEALTH_RC: "3" });
    expect(r.status).toBe(3);
    const rec = releaseCalls(r.calls).filter((c) => c.startsWith("release record"));
    expect(rec).toHaveLength(1);
    expect(rec[0]).toMatch(/--status failed .*--previous-tag release-abc1234-20261115-0123456789ab$/);
    expect(r.stdout).toMatch(/Health check FAILED/);
    expect(r.stdout).toContain("docker tag performance-web:previous performance-web:local");
  });
  it("a manifest write failure after a healthy deploy only warns: the deploy stays successful", () => {
    const r = run([], { RELEASE_FAIL: "record" });
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/WARNING: deployed, but the release manifest was not updated/);
    expect(r.stdout).toContain("Deployed");
  });
  it("keeps PERFORMANCE_SKIP_IMAGE_PRUNE working alongside it", () => {
    const r = run([], { PERFORMANCE_SKIP_IMAGE_PRUNE: "1" });
    expect(r.status).toBe(0);
    expect(prunes(r.calls)).toEqual([]);
    expect(releaseCalls(r.calls)[0]).toBe("release preserve");
  });
  it("no docker call or CLI use can delete anything: no rmi, prune of any kind aside from the opt-out-able legacy one, no release retain/cleanup", () => {
    const r = run([], { PERFORMANCE_SKIP_IMAGE_PRUNE: "1" });
    expect(r.calls.some((c) => /(^|\s)(rmi|rm|prune)(\s|$)|image rm/.test(c))).toBe(false);
  });
});

describe("deploy.sh: the release helper finds node/npx from the CALLER's PATH (regression: nvm is not on deploy.sh's fixed PATH)", () => {
  const bash = (cmd: string, path: string) => spawnSync("/bin/bash", ["-c", cmd], { encoding: "utf8", env: { NODE_ENV: "test", PATH: path } });
  const noNodeInBase = bash("type -P node || type -P npx || true", "/usr/bin:/bin").stdout.trim() === ""; // the missing-tool tests need a base PATH without node
  const preflightClean = (r: ReturnType<typeof run>) => {
    expect(r.calls).toEqual([]); // not one docker or release call: it failed before touching anything
    expect(r.stdout).not.toMatch(/==> checkout/);
  };

  it("the premise: the sanitized PATH alone cannot resolve nvm's node or npx (this is what broke the first version)", () => {
    expect(bash("type -P npx || echo missing", SANITIZED_PATH).stdout.trim()).toBe("missing");
    expect(bash("type -P node || echo missing", SANITIZED_PATH).stdout.trim()).toBe("missing");
    expect(bash("type -P npx", `${nvmBin}:${SANITIZED_PATH}`).stdout.trim()).toBe(join(nvmBin, "npx"));
  });

  it("a real deploy.sh --dry-run succeeds with node/npx only on the caller's (nvm) PATH, running the helper through the real shebang", () => {
    const r = run(["--dry-run"]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(releaseCalls(r.calls)).toEqual(["release preserve --dry-run"]); // the real fake-npx executable ran (it logs this itself)
    expect(r.stdout).toContain(`node ${join(nvmBin, "node")}, npx ${join(nvmBin, "npx")}`);
    expect(r.calls.some((c) => c.startsWith("UNSTUBBED"))).toBe(false);
  });

  it("the helper gets the sanitized PATH first, the node directory only AFTER it, and nothing else from the caller", () => {
    const r = run(["--dry-run"], { PATH: `${nvmBin}:/some/caller/dir:${process.env.PATH ?? ""}` });
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const seen = readFileSync(pathLog, "utf8").trim();
    expect(seen).toBe(`${SANITIZED_PATH}:${nvmBin}:${nvmBin}`); // docker would still resolve from the fixed dirs; node/npx appended, never prepended
    expect(seen).not.toContain("/some/caller/dir");
    expect(seen.startsWith(SANITIZED_PATH)).toBe(true);
  });

  it("a real (non-dry) deploy also works through it, and docker itself still runs from the stub, not from the caller's PATH", () => {
    const r = run([]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(releaseCalls(r.calls)[0]).toBe("release preserve");
    expect(r.calls.filter((c) => c.startsWith("build "))).toHaveLength(2);
    expect(readFileSync(pathLog, "utf8").trim().split("\n").every((l) => l.startsWith(SANITIZED_PATH))).toBe(true);
  });

  it.skipIf(!noNodeInBase)("no node on the caller's PATH: aborts with an actionable message before ANY docker, git-remote or release call", () => {
    const r = run(["--dry-run"], { PATH: "/usr/bin:/bin" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/ABORT: node was not found on the PATH deploy\.sh was started with.*nvm use/);
    preflightClean(r);
  });

  it.skipIf(!noNodeInBase)("node but no npx: aborts the same way", () => {
    const only = join(root, "only-node");
    mkdirSync(only, { recursive: true });
    if (!existsSync(join(only, "node"))) symlinkSync(process.execPath, join(only, "node"));
    const r = run(["--dry-run"], { PATH: `${only}:/usr/bin:/bin` });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/ABORT: npx was not found on the PATH deploy\.sh was started with/);
    preflightClean(r);
  });

  it("tsx missing from node_modules: aborts with 'run npm ci' before ANY docker or release call (also for a real run)", () => {
    const tsx = join(work, "node_modules/.bin/tsx");
    renameSync(tsx, `${tsx}.off`);
    try {
      for (const args of [["--dry-run"], []]) {
        const r = run(args);
        expect(r.status, args.join(" ")).toBe(1);
        expect(r.stderr).toMatch(/ABORT: node_modules\/\.bin\/tsx is missing in .*npm ci/);
        preflightClean(r);
      }
    } finally {
      renameSync(`${tsx}.off`, tsx);
    }
  });

  it("preservation failure through the real executables still stops everything before backup, tag, prune, build, migrate, recreate and cleanup", () => {
    const r = run([], { RELEASE_FAIL: "preserve" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/could not preserve the running production image.*nothing was changed/);
    expect(r.stdout).not.toMatch(/==> backup/);
    expect(r.calls.some((c) => /^(tag|build|image prune|compose|rmi)/.test(c) || c.includes("migrate") || c.includes("force-recreate"))).toBe(false);
    expect(releaseCalls(r.calls)).toEqual(["release preserve"]); // no record, no retain, no cleanup
  });
});

describe("deploy.sh: PERFORMANCE_SKIP_IMAGE_PRUNE=1", () => {
  it("never runs docker image prune, and says so", () => {
    const r = run([], { PERFORMANCE_SKIP_IMAGE_PRUNE: "1" });
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(prunes(r.calls)).toEqual([]);
    expect(r.calls.some((c) => c.includes("prune"))).toBe(false); // no prune of any kind
    expect(r.stdout).toMatch(/skipped \(PERFORMANCE_SKIP_IMAGE_PRUNE=1\)/);
  });

  it("changes NOTHING else: the docker calls are identical to the default run minus the one prune", () => {
    const withPrune = run([]).calls;
    const skipped = run([], { PERFORMANCE_SKIP_IMAGE_PRUNE: "1" }).calls;
    expect(skipped).toEqual(withPrune.filter((c) => c !== "image prune -f"));
  });

  it("still enforces the 4 GiB free-space gate (no build, no migrate, no recreate when it fails)", () => {
    const r = run([], { PERFORMANCE_SKIP_IMAGE_PRUNE: "1" }, 1_000_000);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/less than 4 GiB/);
    expect(r.calls.some((c) => c.startsWith("build ") || c.includes("migrate") || c.includes("force-recreate"))).toBe(false);
    expect(r.calls.some((c) => c.startsWith("exec performance-db-1 df"))).toBe(true); // the check ran
  });

  it("keeps the rollback tag step", () => {
    const r = run([], { PERFORMANCE_SKIP_IMAGE_PRUNE: "1" });
    expect(r.calls).toContain("tag performance-web:local performance-web:previous");
  });

  it("only accepts 0 or 1, and fails before any docker call", () => {
    for (const bad of ["yes", "true", "2", ""]) {
      if (bad === "") continue; // empty falls back to the default 0
      const r = run([], { PERFORMANCE_SKIP_IMAGE_PRUNE: bad });
      expect(r.status, bad).toBe(1);
      expect(r.stderr).toMatch(/PERFORMANCE_SKIP_IMAGE_PRUNE must be 0 or 1/);
      expect(r.calls).toEqual([]);
    }
  });
});

describe("deploy.sh --dry-run", () => {
  it("states the prune is skipped when asked to, and changes nothing", () => {
    const r = run(["--dry-run"], { PERFORMANCE_SKIP_IMAGE_PRUNE: "1" });
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toMatch(/3\. prune:\s+SKIPPED/);
    expect(r.calls.filter((c) => /^(build|tag|image prune|compose)/.test(c))).toEqual([]);
  });
  it("only READS for the release image (preserve --dry-run: no record, no real preserve) and lists it in the plan", () => {
    const r = run(["--dry-run"]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(releaseCalls(r.calls)).toEqual(["release preserve --dry-run"]);
    expect(r.stdout).toMatch(/0\. release image:/);
    expect(r.stdout).toMatch(/WOULD CREATE performance-web:release-/);
  });
  it("a dry run fails (changing nothing) if the running image cannot be determined", () => {
    const r = run(["--dry-run"], { RELEASE_FAIL: "preserve" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/cannot determine the running production image/);
  });
  it("still describes the prune by default", () => {
    const r = run(["--dry-run"]);
    expect(r.stdout).toMatch(/3\. prune:\s+docker image prune -f/);
    expect(prunes(r.calls)).toEqual([]); // a dry run never executes it
  });
});
