import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Client/server import boundary.
 *
 * A "use client" file is shipped to the browser together with everything it imports. If any of that reaches the
 * database client, Redis, or a Node-only module, the browser bundle silently grows by hundreds of KB (the Prisma
 * runtime alone was ~206 KB gzip on the dashboard and QA Rituals routes) while the page still "works".
 *
 * This walks the import graph from every client component and fails with the offending chain. It is a static check
 * with no runtime effect, so the tsx CLI scripts and tests that legitimately import these modules are unaffected.
 * Type-only imports are erased by the compiler and are ignored.
 */
const SRC = path.resolve(__dirname, "..");

// Bare specifiers that must never be reachable from the browser.
const BANNED_PACKAGES = [
  "@prisma/client",
  "@upstash/redis",
  "server-only",
  "next/headers",
  "bcryptjs",
  "sharp",
  "pdf-lib",
  "openid-client",
  "fs",
  "path",
  "crypto",
  "child_process",
  "net",
  "tls",
  "os",
  "stream",
  "zlib",
];
// Project modules that are the database/connection layer (resolved paths, relative to src/).
// The TCMS client holds an API token that can write to TCMS: it must never be reachable from a browser bundle.
const BANNED_FILES = new Set(["lib/db.ts", "lib/dbPool.ts", "lib/integrations/tcms/client.ts", "lib/integrations/tcms/config.ts"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.(test|d)\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

const files = walk(SRC);
const fileSet = new Set(files);

function resolveLocal(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return null;
  for (const c of [base + ".ts", base + ".tsx", path.join(base, "index.ts"), path.join(base, "index.tsx"), base]) {
    if (fileSet.has(c)) return c;
  }
  return null;
}

type Edge = { spec: string; target: string | null };

/** Runtime imports of one file: static, side-effect, re-export and dynamic import(); type-only ones are dropped. */
function runtimeImports(file: string, text: string): Edge[] {
  const code = text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1")
    .replace(/\bimport\s+type\s+[^;]*?from\s*["'][^"']+["']\s*;?/g, "")
    .replace(/\bexport\s+type\s+\{[^}]*\}\s*from\s*["'][^"']+["']\s*;?/g, "");
  const specs = new Set<string>();
  for (const m of code.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?!type\b)[^;'"]*?\bfrom\s*["']([^"']+)["']/g)) {
    // `import { type A, type B }` is erased entirely by the compiler; keep it conservative and count it only if a value is named.
    const clause = m[0].match(/\{([^}]*)\}/)?.[1];
    if (clause && clause.split(",").map((s) => s.trim()).filter(Boolean).every((s) => s.startsWith("type "))) continue;
    specs.add(m[1]);
  }
  for (const m of code.matchAll(/(?:^|\n)\s*import\s+["']([^"']+)["']/g)) specs.add(m[1]);
  for (const m of code.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) specs.add(m[1]);
  return [...specs].map((spec) => ({ spec, target: resolveLocal(file, spec) }));
}

const isClientFile = (text: string) => /^\s*(?:(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/)\s*)*["']use client["']/.test(text);

const sources = new Map(files.map((f) => [f, readFileSync(f, "utf8")]));
const graph = new Map(files.map((f) => [f, runtimeImports(f, sources.get(f)!)]));
const rel = (f: string) => path.relative(SRC, f).split(path.sep).join("/");

function bannedReason(spec: string, target: string | null): string | null {
  if (target) return BANNED_FILES.has(rel(target)) ? `database layer ${rel(target)}` : null;
  const bare = spec.replace(/^node:/, "");
  return BANNED_PACKAGES.some((p) => bare === p || bare.startsWith(p + "/")) ? `server-only package "${spec}"` : null;
}

/** Shortest import chain from `entry` to a banned module, or null if the browser bundle is clean. */
function findViolation(entry: string): string[] | null {
  const prev = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const { spec, target } of graph.get(cur) ?? []) {
      const reason = bannedReason(spec, target);
      if (reason) {
        const chain: string[] = [];
        for (let n: string | null = cur; n; n = prev.get(n) ?? null) chain.unshift(rel(n));
        return [...chain, reason];
      }
      if (target && !prev.has(target)) {
        prev.set(target, cur);
        queue.push(target);
      }
    }
  }
  return null;
}

describe("client components never reach server-only modules", () => {
  const clients = files.filter((f) => isClientFile(sources.get(f)!));

  it("finds the client components (guards against the scan silently matching nothing)", () => {
    expect(clients.length).toBeGreaterThan(100);
  });

  it("flags a client component that imports the database layer (self-test of the checker)", () => {
    const fake = path.join(SRC, "components/__fake_client.tsx");
    fileSet.add(fake);
    graph.set(fake, [{ spec: "@/lib/db", target: path.join(SRC, "lib/db.ts") }]);
    try {
      expect(findViolation(fake)).toEqual(["components/__fake_client.tsx", "database layer lib/db.ts"]);
    } finally {
      fileSet.delete(fake);
      graph.delete(fake);
    }
  });

  it("no 'use client' file can reach Prisma, Redis, the DB layer or a Node-only module", () => {
    const violations = clients
      .map((f) => ({ f, chain: findViolation(f) }))
      .filter((v) => v.chain)
      .map((v) => v.chain!.join("\n      -> "));
    expect(violations, `Browser bundle would include server-only code:\n  ${violations.join("\n  ")}`).toEqual([]);
  });
});
