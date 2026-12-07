import type { NextResponse } from "next/server";
import { json, pageFrom, rangeFrom, type QualityGate } from "../gate";
import { loadMappings } from "../mappings";
import { DEFAULT_PATTERN_MIN, type EngineInput } from "./engine";
import { cleanProjectKey, loadDefects, type DefectFilters, type DefectOptions } from "./load";

// Request parsing and scope resolution shared by the defect summary and drilldown endpoints.

const int = (v: string | null): number | null => (v !== null && /^\d{1,9}$/.test(v) ? Number(v) : null);

export type DefectView = { input: EngineInput; options: DefectOptions };

/** Parses ?from&to (max 366 days), ?project, ?squad, ?release, ?patternMin (2..50), and loads the viewer's defects. A filter value outside the viewer's options is "not found". */
export async function resolveDefectView(g: Extract<QualityGate, { ok: true }>, q: URLSearchParams, now = new Date()): Promise<DefectView | NextResponse> {
  const range = rangeFrom(q);
  if ("status" in range) return range;
  const projectRaw = (q.get("project") ?? "").trim();
  const project = projectRaw ? cleanProjectKey(projectRaw) : null;
  if (projectRaw && !project) return json({ message: "The project filter is not valid." }, 422);
  const squad = (q.get("squad") ?? "").trim();
  if (squad.length > 100 || /[\u0000-\u001f<>]/.test(squad)) return json({ message: "The squad filter is not valid." }, 422);
  const relRaw = q.get("release");
  const release = relRaw === null || relRaw === "" ? null : int(relRaw);
  if (relRaw && release === null) return json({ message: "release must be a release id." }, 422);
  const pm = q.get("patternMin");
  const patternMin = pm === null || pm === "" ? DEFAULT_PATTERN_MIN : int(pm);
  if (patternMin === null || patternMin < 2 || patternMin > 50) return json({ message: "patternMin must be between 2 and 50." }, 422);

  const mappings = await loadMappings();
  const filters: DefectFilters = { project, squad: squad || null, release };
  const loaded = await loadDefects(g.scope, mappings, filters);
  const o = loaded.options;
  if ((project && !o.projects.includes(project)) || (squad && !o.squads.includes(squad)) || (release !== null && !o.releases.some((r) => r.id === release))) return json({ message: "Not found." }, 404);
  return {
    options: o,
    input: {
      defects: loaded.defects, releases: loaded.releases, categories: loaded.categories, mappings, range, asOf: now,
      params: { patternMin }, truncated: loaded.truncated, hiddenEvidence: loaded.hiddenEvidence,
    },
  };
}

export { pageFrom };
