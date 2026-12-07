// Read-only verification of PRISM's assumptions about GitHub's API, against a DISPOSABLE TEST repository and a separate TEST App.
// Usage (see docs/prism/github-integration-test.md):
//   PRISM_TEST_APP_ID=... PRISM_TEST_INSTALLATION_ID=... PRISM_TEST_APP_KEY_FILE=/path/to/test-app.pem PRISM_TEST_REPO=owner/disposable-repo \
//     npx tsx scripts/prism/verify-github-shapes.ts
// It never reads the production PRISM_GITHUB_* variables, never touches a database, and prints counts and error codes only.
import { createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { installationToken } from "../../src/lib/prism/github/app";
import { PrismReader } from "../../src/lib/prism/github/reader";
import { summarizeShapes, verifyGithubShapes } from "../../src/lib/prism/verify/shapes";

async function main() {
  const { PRISM_TEST_APP_ID: appId, PRISM_TEST_INSTALLATION_ID: installation, PRISM_TEST_APP_KEY_FILE: keyFile, PRISM_TEST_REPO: repo } = process.env;
  if (!appId || !installation || !keyFile || !repo || !/^\d{1,12}$/.test(appId) || !/^\d{1,15}$/.test(installation) || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    console.error("Set PRISM_TEST_APP_ID, PRISM_TEST_INSTALLATION_ID (numbers), PRISM_TEST_APP_KEY_FILE (path to the test App's .pem) and PRISM_TEST_REPO (owner/name of the disposable test repository).");
    process.exit(2);
  }
  const privateKey = createPrivateKey(readFileSync(keyFile, "utf8"));
  const token = await installationToken(installation, { creds: { appId, privateKey } }, "B");
  const checks = await verifyGithubShapes(new PrismReader(token, { requestLimit: 80 }), repo);
  for (const c of checks) console.log(`${c.status.padEnd(4)}  ${c.label}  ->  ${c.detail}`);
  const s = summarizeShapes(checks);
  console.log(`\n${s.pass} passed, ${s.fail} failed, ${s.info} informational (counts only; no repository content is printed)`);
  process.exit(s.fail > 0 ? 1 : 0);
}
main().catch((e) => {
  console.error(`verification could not run: ${e instanceof Error ? e.name : "error"}`);
  process.exit(1);
});
