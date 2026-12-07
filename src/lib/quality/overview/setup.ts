import type { QualityMappings } from "../mappings";
import type { SetupItem } from "./types";

// Setup checklist. PURE: facts in, items out. Every fact is computed over what the viewer may see; nothing here knows about hidden items.
export const SOURCES_HREF = "/performance/quality/sources";
export const REQUIRED_MAPPINGS: { kind: "requirement_type" | "test_execution_type" | "link_tests" | "defect_type"; label: string }[] = [
  { kind: "requirement_type", label: "requirement type" },
  { kind: "test_execution_type", label: "test execution type" },
  { kind: "link_tests", label: "test link type" },
  { kind: "defect_type", label: "defect type" },
];

export type SetupFacts = {
  mappings: QualityMappings;
  /** Evidence refs exist whose subject AND source issue the viewer may see. */
  refsExist: boolean;
  /** Changelog coverage of the issues the viewer may see. */
  history: { complete: number; partial: number; unavailable: number };
  /** Test Completion Reports: only unrestricted viewers may count them. */
  reports: { visible: boolean; withProgress: number };
  /** Visible defects (mapped defect type) and how many carry a current person classification. */
  defects: { total: number; classified: number };
  ingestionEnabled: boolean;
};

export function buildSetup(f: SetupFacts): SetupItem[] {
  const missing = REQUIRED_MAPPINGS.filter((m) => f.mappings[m.kind].length === 0).map((m) => m.label);
  const histTotal = f.history.complete + f.history.partial + f.history.unavailable;
  const items: SetupItem[] = [];

  items.push({
    id: "mappings", label: "Source mappings configured", needsConfigure: true, href: SOURCES_HREF,
    state: missing.length === 0 ? "done" : missing.length < REQUIRED_MAPPINGS.length ? "partial" : "todo",
    detail: missing.length === 0 ? "Requirement, test execution, test link and defect types are mapped." : `Not mapped yet: ${missing.join(", ")}.`,
  });
  items.push({
    id: "evidence", label: "Test evidence materialised", needsConfigure: true, href: SOURCES_HREF,
    state: f.refsExist ? "done" : "todo",
    detail: f.refsExist ? "Test evidence references exist for issues you can see." : "No test evidence references exist for issues you can see. An evidence-materialisation run has not produced any yet.",
  });
  items.push({
    id: "history", label: "Changelog history backfilled (Phase 3)", needsConfigure: true, href: "/performance",
    state: f.history.complete > 0 ? (f.history.partial + f.history.unavailable > 0 ? "partial" : "done") : "todo",
    detail: histTotal === 0 ? "No issue you can see has changelog history; reopen rates stay Unknown until the backfill is run." : `${f.history.complete} of ${histTotal} issues you can see have a complete changelog.`,
  });
  items.push(f.reports.visible
    ? {
      id: "reports", label: "Test Completion Reports with progress", needsConfigure: false, href: "/qa/test-report-completion",
      state: f.reports.withProgress > 0 ? "done" : "todo",
      detail: f.reports.withProgress > 0 ? `${f.reports.withProgress} report${f.reports.withProgress === 1 ? " has" : "s have"} progress points.` : "No Test Completion Report has progress points yet.",
    }
    : { id: "reports", label: "Test Completion Reports with progress", needsConfigure: false, href: null, state: "restricted", detail: "Test report content is shown to viewers with unrestricted visibility only." });
  items.push({
    id: "classified", label: "Defects classified", needsConfigure: false, href: "/performance/quality/defects",
    state: f.mappings.defect_type.length === 0 ? "todo" : f.defects.total === 0 ? "todo" : f.defects.classified === 0 ? "todo" : f.defects.classified < f.defects.total ? "partial" : "done",
    detail: f.mappings.defect_type.length === 0 ? "No defect type is mapped, so there is nothing to classify."
      : f.defects.total === 0 ? "No defect you can see exists yet."
      : `${f.defects.classified} of ${f.defects.total} defects you can see are classified.`,
  });
  items.push({ id: "results", label: "Per-test results source", needsConfigure: false, href: null, state: "unavailable", detail: "Not available: no source supplies per-test pass/fail results, so automation coverage and per-test pass rates stay Unavailable." });
  items.push({
    id: "ingestion", label: "Evidence ingestion switch", needsConfigure: true, href: SOURCES_HREF,
    state: f.ingestionEnabled ? "done" : "todo",
    detail: f.ingestionEnabled ? "The manual evidence-materialisation run is switched on." : "The manual evidence-materialisation run is switched off.",
  });
  return items;
}
