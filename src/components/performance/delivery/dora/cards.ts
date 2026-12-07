import type { MetricKey } from "@/lib/delivery/dora/definitions";
import type { Evidence } from "@/lib/delivery/types";
import type { Completeness } from "./MetricCard";
import { fmtHours, fmtPct, type Summary } from "./shared";

// Turns the analysis into card contents. Pure: an unknown value yields value === null plus its reason, never a zero.

export type CardProps = { metric: MetricKey; value: string | null; secondary?: string; reason?: string; evidence: Evidence; completeness: Completeness; notes: string[] };
type A = Summary["analysis"];
const n = (x: number | undefined) => String(x ?? 0);
const cov = (c: { full: number; partial: number; none: number }) => `${c.full} full, ${c.partial} partial, ${c.none} none`;

export function buildCards(a: A): CardProps[] {
  const f = a.frequency, l = a.leadTime, c = a.changeFailureRate, r = a.recovery;
  const cards: CardProps[] = [];
  cards.push({
    metric: "deploymentFrequency", evidence: f.evidence, notes: f.notes,
    value: f.value.status === "ok" ? String(f.value.value.count) : null,
    reason: f.value.status === "unknown" ? f.value.reason : undefined,
    secondary: f.value.status === "ok" ? `production deployments${f.value.value.rollbacks ? `, ${f.value.value.rollbacks} flagged as rollbacks` : ""}` : undefined,
    completeness: [
      { label: "Failed (not counted)", value: n(f.counts.failed) }, { label: "Incomplete (no terminal status)", value: n(f.counts.incomplete) },
      { label: "Excluded: non-production", value: n(f.counts.nonProduction) }, { label: "Excluded: environment not classified", value: n(f.counts.unknownEnvironment) },
      { label: "Repository coverage", value: cov(f.coverage) },
    ],
  });
  cards.push({
    metric: "changeLeadTime", evidence: l.evidence, notes: l.notes,
    value: l.value.status === "ok" ? fmtHours(l.value.value.medianHours) : null,
    reason: l.value.status === "unknown" ? l.value.reason : undefined,
    secondary: l.value.status === "ok" ? `median of ${l.value.value.n} changes · p90 ${fmtHours(l.value.value.p90Hours)}` : undefined,
    completeness: [
      { label: "Not yet deployed or association missing", value: l.counts.notDeployed === undefined ? "n/a (service filter)" : n(l.counts.notDeployed) },
      { label: "Reverts excluded", value: n(l.counts.reverts) }, { label: "Reconstructed", value: n(l.counts.reconstructed) }, { label: "No stored commit time", value: n(l.counts.noStartTime) },
    ],
  });
  cards.push({
    metric: "changeFailureRate", evidence: c.evidence, notes: c.notes,
    value: c.value.status === "ok" ? fmtPct(c.value.value.rate) : null,
    reason: c.value.status === "unknown" ? c.value.reason : undefined,
    secondary: c.value.status === "ok" ? `${c.value.value.failures} failures of ${c.value.value.eligible} production deployments` : undefined,
    completeness: [
      { label: "Failed deployments", value: n(c.failedDeployments) }, { label: "Eligible deployments", value: n(c.eligibleAll) },
      { label: "Incident candidates (not counted)", value: n(c.counts.candidatesNotCounted) }, { label: "Incident coverage", value: cov(c.coverage) },
    ],
  });
  cards.push({
    metric: "recoveryTime", evidence: r.evidence, notes: r.notes,
    value: r.value.status === "ok" ? fmtHours(r.value.value.medianHours) : null,
    reason: r.value.status === "unknown" ? r.value.reason : undefined,
    secondary: r.value.status === "ok" ? `median of ${r.value.value.completed} completed recoveries · p90 ${fmtHours(r.value.value.p90Hours)}` : undefined,
    completeness: [
      { label: "Unresolved (censored)", value: n(r.counts.unresolved) },
      { label: "Oldest unresolved so far", value: r.censored[0] ? fmtHours(r.censored[0].openHoursSoFar) : "none" },
      { label: "No recovery evidence", value: n(r.noRecoveryEvidence) },
    ],
  });
  cards.push({ metric: "reworkRate", evidence: "unavailable", value: null, reason: a.rework.reason, completeness: [], notes: [] });
  return cards;
}
