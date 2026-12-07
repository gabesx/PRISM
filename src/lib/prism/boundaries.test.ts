import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Structural guarantees about the PRISM code, checked on the source so a later change cannot quietly break them: where credentials are read,
 * which GitHub credentials PRISM may never touch, what PRISM may send to GitHub (Phase A cannot write), and what the browser may import.
 */
const ROOT = process.cwd();
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
const rel = (f: string) => relative(ROOT, f).split(sep).join("/");
const source = (dirs: string[]) =>
  dirs
    .flatMap((d) => walk(join(ROOT, d)))
    .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.(ts|tsx)$/.test(f) && !/\/test[A-Z]\w*\.ts$/.test(f)) // test-only helpers (testKeys, testGithub) are not application code
    .map((f) => ({ file: rel(f), text: readFileSync(f, "utf8") }));

const server = source(["src/lib/prism", "src/app/api/prism"]);
// GitHub Docs signs a person in with the GitHub App's user authorization. That is the ONLY other place PRISM sets a request method, and exactly these:
// two POSTs to the OAuth token endpoint (exchange the code, refresh the token) and one DELETE that revokes PRISM's own user token when the person
// disconnects. None of them reads or changes a repository, an organisation or an installation. Anything else still fails the tests below.
const DOCS_AUTH = "src/lib/prism/docs/userAuth.ts";
const all = source(["src/lib/prism", "src/app/api/prism", "src/components/prism", "src/app/(prism)", "src/app/(authenticated)/settings/prism"]);

describe("credentials", () => {
  it("only config.ts reads the GitHub App environment values", () => {
    for (const { file, text } of all) {
      if (file === "src/lib/prism/config.ts") continue;
      expect(text, file).not.toMatch(/PRISM_GITHUB_APP_PRIVATE_KEY|PRISM_GITHUB_APP_ID|PRISM_GITHUB_APP_CLIENT_|PRISM_GITHUB_WEBHOOK_SECRET/);
    }
  });
  it("PRISM never touches the existing GitHub credentials or the SCM sync (a broad `repo`-scoped token must never reach PRISM)", () => {
    for (const { file, text } of all) {
      expect(text, file).not.toMatch(/@\/lib\/scm\b|getGithubCreds|getSavedGithubTokens|github\.api_token|github\.oauth_access_token|github\.api_url|GITHUB_OAUTH_/);
    }
  });
  it("nothing uses NEXT_PUBLIC_ values or logs: no console output anywhere in PRISM code (a log line is a place a secret can leak)", () => {
    for (const { file, text } of all) {
      expect(text, file).not.toMatch(/NEXT_PUBLIC_/);
      expect(text, file).not.toMatch(/console\.(log|info|warn|error|debug)/);
    }
  });
  it("client components (those marked \"use client\") import PRISM server modules only as types or pure helpers, so no credential reader can reach the browser bundle", () => {
    for (const { file, text } of all.filter((f) => f.file.startsWith("src/components/prism") && /^\s*"use client"/.test(f.text))) {
      for (const m of text.matchAll(/^import\s+(?!type\b)[^;]*from\s+"@\/lib\/prism\/([^"]+)"/gm)) {
        expect(["constants", "health", "pulls/http", "pulls/mentions", "pulls/messages", "pulls/search"], `${file} imports @/lib/prism/${m[1]} at runtime`).toContain(m[1]);
      }
    }
  });
});

describe("what PRISM may send to GitHub (Phase A cannot write)", () => {
  const github = server.filter((f) => f.file.startsWith("src/lib/prism/github/"));
  it("the only request method PRISM sets itself is the one POST that mints an installation token; there is no PUT, PATCH or DELETE", () => {
    const methods = github.flatMap((f) => [...f.text.matchAll(/method:\s*"([A-Z]+)"/g)].map((m) => `${f.file}:${m[1]}`));
    expect(methods).toEqual(["src/lib/prism/github/app.ts:POST"]);
    for (const { file, text } of server) if (file !== DOCS_AUTH) expect(text, file).not.toMatch(/method:\s*"(PUT|PATCH|DELETE)"/i);
  });
  it("GitHub Docs user authorization sets exactly: one POST helper (token exchange and refresh) and one DELETE (revoke PRISM's own user token); no PUT or PATCH", () => {
    const text = server.find((f) => f.file === DOCS_AUTH)!.text;
    expect([...text.matchAll(/method:\s*"([A-Z]+)"/g)].map((m) => m[1]).sort()).toEqual(["DELETE", "POST"]);
    expect(text.match(/method:\s*"DELETE"[\s\S]{0,400}/)?.[0] ?? "").toContain("access_token"); // the body names the one token being revoked
    expect([...text.matchAll(/\$\{GITHUB_API_URL\}\/(\w+)/g)].map((m) => m[1]).sort()).toEqual(["applications", "user"]);
  });
  it("GitHub requests only ever go to the one fixed host, from constants.ts", () => {
    for (const { file, text } of server) {
      if (file === "src/lib/prism/constants.ts") continue;
      expect(text, file).not.toMatch(/https?:\/\/(?!github\.com\/login)/); // no other URL literal anywhere (comments aside, see below)
    }
  });
  it("no request path is built from request input: the github modules interpolate numeric ids, page numbers, the fixed host and validated, encoded owner/name only", () => {
    for (const f of github) {
      // template literals that are URL paths: they start with `/ or with ${GITHUB_API_URL}
      for (const lit of f.text.matchAll(/`(?:\$\{GITHUB_API_URL\})?\/[^`]*`/g)) {
        for (const m of lit[0].matchAll(/\$\{([^}]+)\}/g)) {
          expect(m[1], `${f.file}: ${lit[0]}`).toMatch(/^(id|page|number|GITHUB_API_URL|encodeURIComponent\(p\.(owner|name)\))$/);
        }
      }
    }
  });
  it("the Phase A installation token is always requested down-scoped to the read-only permission set", () => {
    const app = server.find((f) => f.file === "src/lib/prism/github/app.ts")!;
    expect(app.text).toContain("PHASE_A_TOKEN_PERMISSIONS");
  });
});

describe("Phase B reads: queries only, and isolated from other modules", () => {
  it("GraphQL is reached only through the reader, which refuses anything that is not a query before any request is made", () => {
    for (const { file, text } of server) {
      if (file === "src/lib/prism/github/reader.ts") continue;
      expect(text, `${file} must call GraphQL only on a PrismReader (named reader)`).not.toMatch(/(?<!reader)\.graphql\s*[<(]/);
      // the raw request client, which has an unguarded graphql(), is imported by the reader and the Phase A read helpers only
      if (/from "@\/lib\/delivery\/ingest\/githubClient"/.test(text)) expect(["src/lib/prism/github/reader.ts", "src/lib/prism/github/client.ts"], file).toContain(file);
    }
    const reader = server.find((f) => f.file === "src/lib/prism/github/reader.ts")!;
    expect(reader.text.indexOf("assertQueryOnly(query)")).toBeGreaterThan(-1);
    expect(reader.text.indexOf("assertQueryOnly(query)")).toBeLessThan(reader.text.indexOf("this.c.graphql"));
  });
  it("the word mutation appears nowhere in PRISM source except the guard that refuses it", () => {
    for (const { file, text } of server) {
      if (file === "src/lib/prism/github/reader.ts") continue;
      expect(text, file).not.toMatch(/\bmutation\b/i);
    }
  });
  it("PRISM imports nothing from the Delivery module except its read-only GitHub request client, and never touches delivery_* or scm_* tables", () => {
    for (const { file, text } of server) {
      for (const m of text.matchAll(/from "@\/lib\/delivery\/([^"]+)"/g)) expect(m[1], `${file} imports @/lib/delivery/${m[1]}`).toBe("ingest/githubClient");
      expect(text, file).not.toMatch(/prisma\.(delivery|scm|confluence)\w*\.|tx\.(delivery|scm)\w*\.|\.deliveryPullRequest|\.scmRepository|\.scmActivity/);
    }
  });
  it("the Delivery and SCM modules never import PRISM (the two pull request pipelines stay separate)", () => {
    for (const { file, text } of source(["src/lib/delivery", "src/lib/scm"])) expect(text, file).not.toMatch(/@\/lib\/prism/);
  });
  it("only the installation-token request sets a request method (queries go through the shared client, which is not part of PRISM)", () => {
    const methods = server.flatMap((f) => [...f.text.matchAll(/method:\s*"([A-Z]+)"/g)].map((m) => `${f.file}:${m[1]}`));
    expect(methods.sort()).toEqual(["src/lib/prism/docs/userAuth.ts:DELETE", "src/lib/prism/docs/userAuth.ts:POST", "src/lib/prism/github/app.ts:POST"]);
  });
});

