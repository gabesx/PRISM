import type { NextResponse } from "next/server";
import { json, rangeFrom } from "../gate";
import { coverageFor, visibleRepositories, type VisibleRepository } from "../coverage";
import type { DeliveryScope } from "../scope";
import type { Coverage, Dataset } from "../types";

// Request parsing and scope resolution shared by the PR & Review Flow and CI/CD Health endpoints.

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 100;

export type ViewFilters = { range: { from: Date; to: Date }; repositoryId: number | null; squad: string | null };

const int = (v: string | null): number | null => (v !== null && /^\d{1,9}$/.test(v) ? Number(v) : null);

/** page >= 1; pageSize in 1..100 (default 50). Out-of-range values are clamped, never unbounded. */
export function pagingFrom(q: URLSearchParams): { page: number; pageSize: number } {
  const page = Math.max(1, int(q.get("page")) ?? 1);
  const size = int(q.get("pageSize")) ?? DEFAULT_PAGE_SIZE;
  return { page, pageSize: Math.min(MAX_PAGE_SIZE, Math.max(1, size)) };
}

/** A bounded number list such as ?thresholds=24,72 (at most 3 values in 1..720). Anything invalid falls back to the default. */
export function hoursList(v: string | null, fallback: number[]): number[] {
  if (!v) return fallback;
  const xs = v.split(",").map((x) => Number(x.trim()));
  return xs.length >= 1 && xs.length <= 3 && xs.every((x) => Number.isFinite(x) && x >= 1 && x <= 720) ? [...new Set(xs)] : fallback;
}
export const boundedInt = (v: string | null, lo: number, hi: number, fallback: number): number => {
  const n = int(v);
  return n !== null && n >= lo && n <= hi ? n : fallback;
};

export function filtersFrom(q: URLSearchParams): ViewFilters | NextResponse {
  const range = rangeFrom(q);
  if ("status" in range) return range;
  const repo = q.get("repository");
  const repositoryId = repo === null || repo === "" ? null : int(repo);
  if (repo && repositoryId === null) return json({ message: "repository must be a repository id." }, 422);
  const squad = (q.get("squad") ?? "").trim();
  if (squad.length > 100 || /[\u0000-\u001f<>]/.test(squad)) return json({ message: "The squad filter is not valid." }, 422);
  return { range, repositoryId, squad: squad || null };
}

export type Resolved = {
  /** The repositories the metrics are computed over: visible AND matching the filters. */
  repos: VisibleRepository[];
  /** Filter options: visible repositories and the squads of visible repositories only. */
  options: { repositories: { id: number; fullName: string; squad: string | null }[]; squads: string[] };
  notFound: boolean;
};

/** Resolves filters against the viewer's visible repositories. A repository outside the scope is indistinguishable from a missing one. */
export async function resolveRepositories(scope: DeliveryScope, f: ViewFilters, now = new Date()): Promise<Resolved> {
  const visible = await visibleRepositories(scope, now);
  const options = {
    repositories: visible.filter((r) => !r.archived).map((r) => ({ id: r.id, fullName: r.fullName, squad: r.squad })),
    squads: [...new Set(visible.map((r) => r.squad).filter((s): s is string => !!s))].sort((a, b) => a.localeCompare(b)),
  };
  if (f.repositoryId !== null && !visible.some((r) => r.id === f.repositoryId)) return { repos: [], options, notFound: true };
  let repos = visible;
  if (f.repositoryId !== null) repos = repos.filter((r) => r.id === f.repositoryId);
  if (f.squad !== null) repos = repos.filter((r) => r.squad === f.squad); // unmapped repositories (squad null) match no squad
  return { repos, options, notFound: false };
}

/** Coverage for one dataset, keyed by repository id. */
export async function datasetCoverage(ids: number[], dataset: Dataset): Promise<Map<number, Coverage | undefined>> {
  const all = await coverageFor(ids, [dataset]);
  return new Map(ids.map((id) => [id, all.get(id)?.get(dataset)]));
}

/** Chunks a list so no query binds an unbounded number of parameters. */
export function chunks<T>(xs: T[], n = 5000): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}
