import type { Evidence, Measured } from "@/lib/delivery/types";
import type { CiHeadline, DoraHeadline, PrHeadline, Section } from "@/lib/delivery/overview/headline";
import type { MetricResult } from "@/lib/delivery/dora/engine";
import { fmtHours, fmtMinutes, fmtNum, fmtPct } from "../prs/shared";

// Pure mapping from the overview payload to card contents. An Unknown value yields state "unknown", value null and its reason: never a zero.

export type OverviewCard = {
  key: string;
  label: string;
  group: "DORA" | "Pull requests" | "CI";
  state: "value" | "unknown" | "error";
  value: string | null;
  unit: string;
  secondary?: string;
  reason?: string;
  evidence: Evidence | null;
  href: string;
};

export type OverviewPayload = {
  dora: Section<DoraHeadline>;
  prs: Section<PrHeadline>;
  ci: Section<CiHeadline>;
};

/** "3.2 h" -> ["3.2", "h"]; "12%" -> ["12", "%"]. */
export function splitUnit(s: string): { value: string; unit: string } {
  const m = /^(-?[\d.,]+)\s*(.*)$/.exec(s);
  return m ? { value: m[1], unit: m[2] } : { value: s, unit: "" };
}

function make<T>(base: Pick<OverviewCard, "key" | "label" | "group" | "href">, m: Measured<T>, evidence: Evidence, fmt: (v: T) => string, unit: string, secondary?: (v: T) => string): OverviewCard {
  if (m.status === "unknown") return { ...base, state: "unknown", value: null, unit: "", reason: m.reason, evidence };
  const text = fmt(m.value);
  const split = unit ? { value: text, unit } : splitUnit(text);
  return { ...base, state: "value", value: split.value, unit: split.unit, secondary: secondary?.(m.value), evidence };
}

const errorCards = (group: OverviewCard["group"], href: string, items: [string, string][], message: string): OverviewCard[] =>
  items.map(([key, label]) => ({ key, label, group, href, state: "error", value: null, unit: "", reason: message, evidence: null }));

const metric = <V,>(r: MetricResult<V>) => ({ m: r.value, evidence: r.evidence });

export function buildHeadlineCards(o: OverviewPayload): OverviewCard[] {
  const out: OverviewCard[] = [];
  const dora = "/performance/delivery/dora", prs = "/performance/delivery/prs", ci = "/performance/delivery/ci";
  if (o.dora.status === "error") {
    out.push(...errorCards("DORA", dora, [["frequency", "Deployment frequency"], ["leadTime", "Change lead time"], ["cfr", "Change failure rate"], ["recovery", "Recovery time"]], o.dora.message));
  } else {
    const d = o.dora;
    const f = metric(d.frequency), l = metric(d.leadTime), c = metric(d.changeFailureRate), r = metric(d.recovery);
    out.push(
      make({ key: "frequency", label: "Deployment frequency", group: "DORA", href: dora }, f.m, f.evidence, (v) => String(v.count), "production deployments", (v) => (v.rollbacks ? `${v.rollbacks} flagged as rollbacks` : "")),
      make({ key: "leadTime", label: "Change lead time (median)", group: "DORA", href: dora }, l.m, l.evidence, (v) => fmtHours(v.medianHours), "", (v) => `p90 ${fmtHours(v.p90Hours)} · ${v.n} changes`),
      make({ key: "cfr", label: "Change failure rate", group: "DORA", href: dora }, c.m, c.evidence, (v) => fmtPct(v.rate), "", (v) => `${v.failures} of ${v.eligible} production deployments`),
      make({ key: "recovery", label: "Recovery time (median)", group: "DORA", href: dora }, r.m, r.evidence, (v) => fmtHours(v.medianHours), "", (v) => `p90 ${fmtHours(v.p90Hours)} · ${v.completed} recoveries${v.unresolved ? ` · ${v.unresolved} unresolved` : ""}`),
    );
  }
  if (o.prs.status === "error") {
    out.push(...errorCards("Pull requests", prs, [["prOpened", "PRs opened"], ["prMerged", "PRs merged"], ["prOpen", "PRs still open"], ["firstReview", "Time to first review (median)"], ["awaiting", "Awaiting review now"]], o.prs.message));
  } else {
    const p = o.prs;
    const n = (v: number) => String(v);
    out.push(
      make({ key: "prOpened", label: "PRs opened", group: "Pull requests", href: prs }, p.opened, p.evidence, n, "pull requests"),
      make({ key: "prMerged", label: "PRs merged", group: "Pull requests", href: prs }, p.merged, p.evidence, n, "pull requests"),
      make({ key: "prOpen", label: "PRs still open", group: "Pull requests", href: prs }, p.stillOpen, p.evidence, n, "pull requests"),
      make({ key: "firstReview", label: "Time to first review (median)", group: "Pull requests", href: prs }, p.firstReview.value, p.firstReview.evidence, fmtHours, "", () => `${p.firstReview.n} reviewed PRs`),
      make({ key: "awaiting", label: "Awaiting review now", group: "Pull requests", href: prs }, p.awaitingNow, p.evidence, n, "pull requests"),
    );
  }
  if (o.ci.status === "error") {
    out.push(...errorCards("CI", ci, [["ciSuccess", "CI success rate"], ["ciDuration", "CI duration (median)"]], o.ci.message));
  } else {
    const c = o.ci;
    out.push(
      make({ key: "ciSuccess", label: "CI success rate", group: "CI", href: ci }, c.successRate.value, c.successRate.evidence, fmtPct, "", () => `${c.successRate.success} of ${c.successRate.denominator} completed runs`),
      make({ key: "ciDuration", label: "CI duration (median)", group: "CI", href: ci }, c.duration.value, c.duration.evidence, fmtMinutes, "", () => `${fmtNum(c.duration.n)} runs`),
    );
  }
  return out;
}

export const NAV_CARDS = [
  { href: "/performance/delivery/dora", title: "DORA Metrics", text: "Deployment frequency, change lead time, change failure rate and recovery time, with the evidence behind each." },
  { href: "/performance/delivery/prs", title: "PR & Review Flow", text: "How pull requests move from open to merged, and where they wait." },
  { href: "/performance/delivery/ci", title: "CI/CD Health", text: "Pipeline success, duration, queueing and repeated failures." },
  { href: "/performance/delivery/reliability", title: "Reliability", text: "Delivery risks and reliability rules." },
] as const;
