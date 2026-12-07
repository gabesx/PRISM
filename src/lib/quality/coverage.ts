import { prisma } from "@/lib/db";
import type { QualityDataset } from "./types";

// What each quality dataset covers. No row = Unknown (never materialised), not "nothing exists". test_results is always unavailable: no source in this
// repository supplies per-test pass/fail results.
export type QualityCoverage = { dataset: QualityDataset; status: "complete" | "partial" | "failed" | "unavailable" | "none"; coveredFrom: Date | null; coveredTo: Date | null; lastSuccessAt: Date | null; itemCount: number; note: string | null };

export async function loadQualityCoverage(scopeKeys: string[] = ["global"]): Promise<Map<string, Map<QualityDataset, QualityCoverage>>> {
  const rows = await prisma.qualitySourceCoverage.findMany({ where: { scopeKey: { in: scopeKeys } } });
  const out = new Map<string, Map<QualityDataset, QualityCoverage>>();
  for (const k of scopeKeys) out.set(k, new Map());
  for (const r of rows) out.get(r.scopeKey)?.set(r.dataset as QualityDataset, { dataset: r.dataset as QualityDataset, status: r.status as QualityCoverage["status"], coveredFrom: r.coveredFrom, coveredTo: r.coveredTo, lastSuccessAt: r.lastSuccessAt, itemCount: r.itemCount, note: r.note });
  return out;
}

/** Coverage for one dataset, `none` when nothing was ever recorded. test_results is forced to unavailable. */
export function coverageOf(map: Map<QualityDataset, QualityCoverage> | undefined, dataset: QualityDataset): QualityCoverage {
  if (dataset === "test_results") return { dataset, status: "unavailable", coveredFrom: null, coveredTo: null, lastSuccessAt: null, itemCount: 0, note: "No source supplies per-test pass/fail results." };
  return map?.get(dataset) ?? { dataset, status: "none", coveredFrom: null, coveredTo: null, lastSuccessAt: null, itemCount: 0, note: null };
}

/** Can a metric claim anything from this coverage? complete/partial yes (partial is flagged incomplete); none/failed/unavailable no. */
export const usable = (c: QualityCoverage): "full" | "partial" | "none" => (c.status === "complete" ? "full" : c.status === "partial" ? "partial" : "none");
