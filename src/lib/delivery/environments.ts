import type { EnvClass } from "./types";

// Which deployment environments count as production. The names come from the delivery.environments setting; with nothing configured every
// environment is Unknown. A name is never assumed to be production because it "looks like" production.

export type EnvironmentConfig = { production: string[]; nonProduction: string[] };
export const DEFAULT_ENVIRONMENTS: EnvironmentConfig = { production: [], nonProduction: [] };

const norm = (s: string) => s.trim().toLowerCase();

export function parseEnvironmentConfig(raw: unknown): { ok: true; config: EnvironmentConfig } | { ok: false; message: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, message: "Environment settings must be an object." };
  const r = raw as Record<string, unknown>;
  const read = (k: "production" | "nonProduction"): string[] | string => {
    const v = r[k] ?? [];
    if (!Array.isArray(v) || v.length > 50) return `${k} must be a list of at most 50 names.`;
    const out: string[] = [];
    for (const x of v) {
      if (typeof x !== "string" || !norm(x) || x.length > 120 || /[\u0000-\u001f]/.test(x)) return `${k} contains an invalid name.`;
      if (!out.includes(norm(x))) out.push(norm(x));
    }
    return out;
  };
  const production = read("production");
  const nonProduction = read("nonProduction");
  if (typeof production === "string") return { ok: false, message: production };
  if (typeof nonProduction === "string") return { ok: false, message: nonProduction };
  const both = production.find((n) => nonProduction.includes(n));
  if (both) return { ok: false, message: `"${both}" is listed as both production and non-production.` };
  return { ok: true, config: { production, nonProduction } };
}

/** Production only when listed as such; non-production only when listed as such; everything else Unknown. */
export function classifyEnvironment(raw: string, cfg: EnvironmentConfig): EnvClass {
  const n = norm(raw);
  if (cfg.production.includes(n)) return "production";
  if (cfg.nonProduction.includes(n)) return "non_production";
  return "unknown";
}
