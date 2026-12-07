// Payload of the Quality Overview. Pure types: the overview COMPOSES the Test Coverage and Defect Intelligence engines and recomputes nothing.
import type { Measured, QualityDataset, QualityEvidence } from "../types";
import type { Rate } from "../testcoverage/engine";

export type SectionError = { status: "error"; message: string };
export type Sect<T> = ({ status: "ok" } & T) | SectionError;

export type RequirementsPart = {
  state: "ok" | "unavailable"; reason: string | null;
  eligible: number; excluded: { deleted: number; cancelled: number }; deliveryUndetermined: number;
  buckets: { noEvidence: number; plannedOnly: number; executed: number } | null;
  stateUnknownOnly: number | null;
  design: Rate; execution: Rate; truncated: boolean;
};
export type ReportsPart = { state: "ok" | "unknown" | "restricted"; reason: string | null; takenAt: string | null; planned: number | null; ran: number | null; rate: Measured<number>; evidence: QualityEvidence };
export type RegressionPart = { state: "ok" | "unavailable" | "restricted"; reason: string | null; takenAt: string | null; passed: number | null; failed: number | null; rate: Measured<number>; evidence: QualityEvidence };
export type AutomationPart = { state: "unavailable"; reason: string; enabledBy: string; evidence: "unavailable" };
/** Whose defects the figures cover. "organisation": unrestricted viewer. "visible": a restricted viewer, only defects assigned to visible people.
 *  "none": a restricted viewer with no visible people, so no scope can be evaluated at all (never an observed zero). */
export type DefectScope = "organisation" | "visible" | "none";
/** What the escape figure is built on: no defects at all, defects but no classification, some classified, all classified. */
export type EscapeBasis = "no_defects" | "unclassified" | "partial" | "classified";
export type DefectsPart = {
  scope: DefectScope;
  available: boolean; reason: string | null; evidence: QualityEvidence; truncated: boolean;
  volume: Measured<number>; openNow: Measured<number>; openUnknownCategory: number; criticalOpen: Measured<number>;
  reopen: { rate: Measured<number>; evidence: QualityEvidence; reopened: number; resolvedWithHistory: number };
  escapes: { confirmed: Measured<number>; caveat: string | null; evidence: QualityEvidence; basis: EscapeBasis };
  classified: { rate: Measured<number>; classified: number | null; total: number | null };
};

export type FreshnessStatus = "complete" | "partial" | "failed" | "unavailable" | "none" | "restricted";
export type FreshnessRow = {
  dataset: QualityDataset; label: string; status: FreshnessStatus; statusText: string;
  lastSuccessAt: string | null; ageHours: number | null; stale: boolean; stalenessText: string;
  coveredFrom: string | null; coveredTo: string | null; itemCount: number | null; note: string | null;
};

export type SetupState = "done" | "partial" | "todo" | "restricted" | "unavailable";
export type SetupItem = { id: string; label: string; state: SetupState; detail: string; href: string | null; needsConfigure: boolean };

export type OverviewOptions = { projects: string[]; squads: string[]; releases: { versionId: number; projectKey: string; name: string; released: boolean }[] };

export type Overview = {
  range: { from: string; to: string }; asOf: string; restricted: boolean;
  /** Part of the evidence is outside the viewer's visibility. A boolean, never a count. */
  hiddenEvidence: boolean;
  requirements: Sect<RequirementsPart>;
  reports: Sect<ReportsPart>;
  regression: Sect<RegressionPart>;
  automation: Sect<AutomationPart>;
  defects: Sect<DefectsPart>;
  freshness: Sect<{ rows: FreshnessRow[] }>;
  setup: Sect<{ items: SetupItem[] }>;
  options: OverviewOptions;
  release: { id: number; name: string } | null;
  capabilities: { evidence: boolean; configure: boolean };
};
