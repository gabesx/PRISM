import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_ENDPOINTS, API_AREAS } from "./catalog";
import { ACCESS_LABEL } from "./types";

/**
 * The API contract page must not drift from the code: every route file is documented, every documented method really is exported,
 * and nothing is documented twice. A new or changed route fails here until the catalog is updated.
 */
const API_ROOT = join(process.cwd(), "src/app/api");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return routeFiles(full);
    return name === "route.ts" ? [full] : [];
  });
}

function actualEndpoints(): Set<string> {
  const out = new Set<string>();
  for (const file of routeFiles(API_ROOT)) {
    const path = "/api/" + relative(API_ROOT, file).split(sep).slice(0, -1).join("/");
    const src = readFileSync(file, "utf8");
    for (const m of METHODS) {
      const direct = new RegExp(`export\\s+(?:async\\s+)?(?:function|const)\\s+${m}\\b`).test(src);
      const list = [...src.matchAll(/export\s*\{([^}]*)\}/g)].some((x) => x[1].split(",").some((n) => n.trim().split(/\s+as\s+/).pop() === m));
      if (direct || list) out.add(`${m} ${path.replace(/\/$/, "")}`);
    }
  }
  return out;
}

describe("API contract catalog", () => {
  const documented = ALL_ENDPOINTS.map((e) => `${e.method} ${e.path}`);

  it("documents every exported route handler", () => {
    const missing = [...actualEndpoints()].filter((k) => !documented.includes(k)).sort();
    expect(missing, `undocumented endpoints:\n${missing.join("\n")}`).toEqual([]);
  });

  it("documents no endpoint that does not exist", () => {
    const actual = actualEndpoints();
    const stale = documented.filter((k) => !actual.has(k)).sort();
    expect(stale, `documented but not exported:\n${stale.join("\n")}`).toEqual([]);
  });

  it("lists each endpoint once", () => {
    const dup = documented.filter((k, i) => documented.indexOf(k) !== i);
    expect(dup).toEqual([]);
  });

  it("gives every endpoint a summary and a known access tier, and every area an id, label and blurb", () => {
    for (const e of ALL_ENDPOINTS) {
      expect(e.summary.trim().length, `${e.method} ${e.path} summary`).toBeGreaterThan(8);
      expect(ACCESS_LABEL[e.access], `${e.method} ${e.path} access`).toBeDefined();
      expect(e.path.startsWith("/api/")).toBe(true);
      // a capability-gated endpoint must say which capability
      if (e.access === "capability") expect(e.restrictions.join(" ").length, `${e.method} ${e.path} names no capability`).toBeGreaterThan(10);
    }
    expect(new Set(API_AREAS.map((a) => a.id)).size).toBe(API_AREAS.length);
    for (const a of API_AREAS) expect(a.label && a.blurb && a.endpoints.length).toBeTruthy();
  });
});
