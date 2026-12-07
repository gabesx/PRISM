import type { NextResponse } from "next/server";
import { json, rangeFrom } from "../gate";
import { cleanProject } from "@/lib/performance/sprintAnalytics/load";

// Filters shared by the summary, drilldown and snapshot endpoints. Pure parsing: nothing here touches the database.
export type CoverageFilters = {
  project: string | null; squad: string | null; release: number | null;
  /** Optional period, half-open UTC [from, to), at most 366 days; applied to the requirement's created or resolved date. */
  period: { from: Date; to: Date } | null; basis: "created" | "resolved";
  /** Snapshots are read at or before this instant (the end of the chosen day, never in the future). */
  asOf: Date;
};

export function filtersFrom(q: URLSearchParams, now: Date): CoverageFilters | NextResponse {
  const rawProject = q.get("project");
  const project = cleanProject(rawProject);
  if (rawProject && !project) return json({ message: "The project key is not valid." }, 422);
  const squadRaw = q.get("squad");
  if (squadRaw && (squadRaw.length > 100 || /[\u0000-\u001f]/.test(squadRaw))) return json({ message: "The squad is not valid." }, 422);
  const relRaw = q.get("release");
  if (relRaw && !/^\d{1,9}$/.test(relRaw)) return json({ message: "The release is not valid." }, 422);
  const basis = q.get("basis") ?? "created";
  if (basis !== "created" && basis !== "resolved") return json({ message: "basis must be created or resolved." }, 422);
  let period: CoverageFilters["period"] = null;
  if (q.get("from") || q.get("to")) {
    const r = rangeFrom(q);
    if ("status" in r) return r;
    period = r;
  }
  let asOf = now;
  const a = q.get("asOf");
  if (a) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(a) || Number.isNaN(Date.parse(`${a}T00:00:00Z`))) return json({ message: "asOf must be YYYY-MM-DD." }, 422);
    const end = new Date(Date.parse(`${a}T00:00:00Z`) + 86_400_000 - 1);
    asOf = end < now ? end : now;
  }
  return { project, squad: squadRaw || null, release: relRaw ? Number(relRaw) : null, period, basis, asOf };
}

/** The scope a snapshot is stored under (the table allows release | project | squad). Release wins; mixing a release with a squad, or a squad with a project, is ambiguous. */
export function snapshotScope(f: Pick<CoverageFilters, "project" | "squad" | "release">): { kind: "release" | "project" | "squad"; ref: string } | { error: string } {
  if (f.release !== null) return f.squad ? { error: "Choose either a release or a squad to save a snapshot, not both." } : { kind: "release", ref: String(f.release) };
  if (f.squad) return f.project ? { error: "Choose either a project or a squad to save a snapshot, not both." } : { kind: "squad", ref: f.squad };
  if (f.project) return { kind: "project", ref: f.project };
  return { error: "Choose a project, a squad or a release to save a snapshot." };
}
