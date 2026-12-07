/**
 * CI step: audit production dependencies and fail on any high/critical finding that
 * is not a specific, unexpired accepted advisory, and on any audit that did not produce
 * a readable report (see auditGate.ts).
 *
 *   npx tsx scripts/ci/audit-gate.ts
 */
import { spawnSync } from "node:child_process";
import { runGate } from "./auditGate";

// npm audit exits non-zero when it finds anything, so the exit code is not the verdict: the JSON is.
const run = spawnSync("npm", ["audit", "--omit=dev", "--json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const { exitCode, lines } = runGate({ stdout: run.stdout ?? "", stderr: run.stderr ?? "", spawnError: run.error }, new Date().toISOString().slice(0, 10));
for (const line of lines) (exitCode === 0 ? console.log : console.error)(line);
process.exit(exitCode);
