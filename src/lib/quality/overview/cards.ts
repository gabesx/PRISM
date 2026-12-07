import type { Measured, QualityEvidence } from "../types";
import type { Overview } from "./types";

// Headline card mapping. PURE. An Unknown/Unavailable/Restricted/Error value is NEVER a number: value is null and the reason travels with the card.
export type CardState = "value" | "unknown" | "unavailable" | "restricted" | "error";
export type Card = {
  id: string; group: "coverage" | "defects"; label: string; unit: "percent" | "count";
  state: CardState; value: number | null; evidence: QualityEvidence; reason: string | null; detail: string | null; href: string;
};

const COVERAGE = "/performance/quality/coverage", DEFECTS = "/performance/quality/defects";
const fail = (s: { status: "error"; message: string }): { state: CardState; reason: string; evidence: QualityEvidence } => ({ state: "error", reason: s.message, evidence: "unavailable" });

function measured(m: Measured<number>, evidence: QualityEvidence): Pick<Card, "state" | "value" | "reason" | "evidence"> {
  return m.status === "ok" ? { state: "value", value: m.value, reason: null, evidence } : { state: "unknown", value: null, reason: m.reason, evidence: "unavailable" };
}
const of = (n: number | null, d: number | null, what: string): string | null => (n === null || d === null ? null : `${n} of ${d} ${what}`);

export function headlineCards(o: Pick<Overview, "requirements" | "reports" | "regression" | "automation" | "defects">): Card[] {
  const cards: Card[] = [];
  const push = (c: Omit<Card, "detail"> & { detail?: string | null }) => cards.push({ detail: null, ...c });

  // requirement design and execution coverage
  for (const [id, label, key] of [["design", "Requirement design coverage", "design"], ["execution", "Requirement execution coverage", "execution"]] as const) {
    const r = o.requirements;
    if (r.status === "error") { push({ id, label, group: "coverage", unit: "percent", value: null, href: COVERAGE, ...fail(r) }); continue; }
    if (r.state === "unavailable") { push({ id, label, group: "coverage", unit: "percent", state: "unavailable", value: null, evidence: "unavailable", reason: r.reason, href: COVERAGE }); continue; }
    const x = r[key];
    push({ id, label, group: "coverage", unit: "percent", ...measured(x.value, x.evidence), detail: of(x.numerator, x.denominator, "eligible requirements"), href: COVERAGE });
  }

  // test execution coverage from Test Completion Reports
  {
    const [id, label] = ["reports", "Test execution coverage (reports)"];
    const r = o.reports;
    if (r.status === "error") push({ id, label, group: "coverage", unit: "percent", value: null, href: COVERAGE, ...fail(r) });
    else if (r.state === "restricted") push({ id, label, group: "coverage", unit: "percent", state: "restricted", value: null, evidence: "unavailable", reason: r.reason, href: COVERAGE });
    else push({ id, label, group: "coverage", unit: "percent", ...measured(r.rate, r.evidence), detail: of(r.ran, r.planned, "planned tests run"), href: COVERAGE });
  }

  // regression pass rate
  {
    const [id, label] = ["regression", "Regression pass rate"];
    const r = o.regression;
    if (r.status === "error") push({ id, label, group: "coverage", unit: "percent", value: null, href: COVERAGE, ...fail(r) });
    else if (r.state === "restricted") push({ id, label, group: "coverage", unit: "percent", state: "restricted", value: null, evidence: "unavailable", reason: r.reason, href: COVERAGE });
    else if (r.state === "unavailable") push({ id, label, group: "coverage", unit: "percent", state: "unavailable", value: null, evidence: "unavailable", reason: r.reason, href: COVERAGE });
    else push({ id, label, group: "coverage", unit: "percent", ...measured(r.rate, r.evidence), detail: of(r.passed, r.passed !== null && r.failed !== null ? r.passed + r.failed : null, "executed regression tests passed"), href: COVERAGE });
  }

  // automation coverage: Unavailable with the reason
  {
    const [id, label] = ["automation", "Automation coverage"];
    const r = o.automation;
    if (r.status === "error") push({ id, label, group: "coverage", unit: "percent", value: null, href: COVERAGE, ...fail(r) });
    else push({ id, label, group: "coverage", unit: "percent", state: "unavailable", value: null, evidence: "unavailable", reason: r.reason, href: COVERAGE });
  }

  // defects
  const d = o.defects;
  const defect = (id: string, label: string, pick: (x: Extract<typeof d, { status: "ok" }>) => Pick<Card, "state" | "value" | "reason" | "evidence"> & { detail?: string | null }, unit: Card["unit"] = "count") => {
    if (d.status === "error") push({ id, label, group: "defects", unit, value: null, href: DEFECTS, ...fail(d) });
    else if (d.scope === "none") push({ id, label, group: "defects", unit, state: "restricted", value: null, evidence: "unavailable", reason: d.reason, href: DEFECTS });
    else push({ id, label, group: "defects", unit, href: DEFECTS, ...pick(d) });
  };
  // A restricted viewer only ever sees defects assigned to visible people; the cards say so and never present that as an organisation total.
  const SCOPE_NOTE = "Defects with no assignee, or assigned outside your visible people, are not included.";
  const sc = (x: Extract<typeof d, { status: "ok" }>, text: string | null): string | null => (x.scope === "visible" ? (text ? `${text} (your visible scope)` : "Your visible scope") : text);
  const count = (x: Extract<typeof d, { status: "ok" }>, m: Measured<number>, text: string) => (x.scope === "visible" && m.status === "ok" && m.value === 0 ? `0 defects in your visible scope. ${SCOPE_NOTE}` : sc(x, text));
  defect("volume", "Defects created in period", (x) => ({ ...measured(x.volume, x.evidence), detail: count(x, x.volume, "Created inside the chosen period") }));
  defect("open", "Open defects now", (x) => ({ ...measured(x.openNow, x.evidence), detail: x.openUnknownCategory > 0 ? `${x.openUnknownCategory} more have a status whose category is unknown and are not counted.` : count(x, x.openNow, "All periods, as of now") }));
  defect("critical", "Critical open defects", (x) => ({ ...measured(x.criticalOpen, x.evidence), detail: count(x, x.criticalOpen, "Severities mapped as critical, all periods") }));
  defect("reopen", "Defect reopen rate", (x) => ({ ...measured(x.reopen.rate, x.reopen.evidence), detail: sc(x, of(x.reopen.reopened, x.reopen.resolvedWithHistory, "resolved defects with complete history reopened")) }), "percent");
  // Production escapes: a missing classification is never read as "none escaped".
  defect("escapes", "Confirmed production escapes", (x) => {
    const where = x.scope === "visible" ? " in your visible scope" : "";
    if (x.escapes.basis === "no_defects") return { state: "unknown", value: null, evidence: "unavailable", reason: `No defect was created in this period${where}, so there is nothing to classify.` };
    if (x.escapes.basis === "unclassified") return { state: "unknown", value: null, evidence: "unavailable", reason: `No production-escape classification is recorded for the defects created in this period${where}. This does not show that none escaped.` };
    const m = measured(x.escapes.confirmed, x.escapes.evidence);
    return { ...m, detail: x.escapes.basis === "partial" ? `At least ${m.value} confirmed; ${x.escapes.caveat ?? "some defects are not yet classified."}${where ? ` Counted${where}.` : ""}` : sc(x, x.escapes.caveat) };
  });
  defect("classified", "Defect classification completeness", (x) => ({ ...measured(x.classified.rate, x.evidence), detail: sc(x, of(x.classified.classified, x.classified.total, "defects created in period classified")) }), "percent");
  return cards;
}
