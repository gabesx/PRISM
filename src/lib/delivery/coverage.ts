import { prisma } from "@/lib/db";
import type { Coverage, Dataset, DateRange } from "./types";
import { currentSquadOf, repoWhere, type DeliveryScope } from "./scope";

// Source coverage and repository listing, scoped to what the viewer may see. A metric may claim only what coverage supports:
// no coverage row means Unknown (the data was never fetched), not "nothing happened".

export type VisibleRepository = { id: number; fullName: string; provider: string; squad: string | null; archived: boolean };

/** Repositories the viewer may see, with their current squad (null when unmapped or when that squad is not visible to the viewer). */
export async function visibleRepositories(scope: DeliveryScope, now = new Date()): Promise<VisibleRepository[]> {
  const rows = await prisma.scmRepository.findMany({ where: repoWhere(scope, "id"), select: { id: true, fullName: true, provider: true, isArchived: true }, orderBy: { fullName: "asc" } });
  const out: VisibleRepository[] = [];
  for (const r of rows) out.push({ id: r.id, fullName: r.fullName, provider: r.provider, archived: r.isArchived, squad: await currentSquadOf(scope, r.id, now) });
  return out;
}

const NONE = (dataset: Dataset): Coverage => ({ dataset, status: "none", coveredFrom: null, coveredTo: null, lastSuccessAt: null, itemCount: 0 });

/** Coverage per repository and dataset for the given repositories (ids are assumed already scoped by the caller). Missing rows are status "none". */
export async function coverageFor(repositoryIds: number[], datasets: readonly Dataset[]): Promise<Map<number, Map<Dataset, Coverage>>> {
  const rows = repositoryIds.length === 0 ? [] : await prisma.deliverySourceCoverage.findMany({ where: { scopeKey: { in: repositoryIds.map((id) => `repo:${id}`) }, dataset: { in: [...datasets] } } });
  const out = new Map<number, Map<Dataset, Coverage>>();
  for (const id of repositoryIds) out.set(id, new Map(datasets.map((d) => [d, NONE(d)])));
  for (const r of rows) {
    const id = Number(r.scopeKey.slice(5));
    out.get(id)?.set(r.dataset as Dataset, { dataset: r.dataset as Dataset, status: r.status as Coverage["status"], coveredFrom: r.coveredFrom, coveredTo: r.coveredTo, lastSuccessAt: r.lastSuccessAt, itemCount: r.itemCount });
  }
  return out;
}

/** Whether a coverage row supports a claim about the whole range: full, partial (some of it) or none. A failed or unavailable fetch supports nothing. */
export function coverageSupports(c: Coverage | undefined, range: DateRange): "full" | "partial" | "none" {
  if (!c || c.status === "none" || c.status === "failed" || c.status === "unavailable" || !c.coveredFrom || !c.coveredTo) return "none";
  if (c.coveredFrom <= range.from && c.coveredTo >= range.to && c.status === "complete") return "full";
  return c.coveredTo > range.from && c.coveredFrom < range.to ? "partial" : "none";
}

/** Hours since the last successful fetch, or null when there never was one. */
export const staleHours = (c: Coverage | undefined, now: Date): number | null => (c?.lastSuccessAt ? (now.getTime() - c.lastSuccessAt.getTime()) / 3_600_000 : null);
