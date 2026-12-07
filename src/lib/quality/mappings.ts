import { prisma } from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { KEYS as ORG_KEYS } from "@/lib/classification/config";

// What an administrator says each Jira name MEANS for quality metrics. The mapping is data (quality_source_mappings), never inferred from a name:
// with no mapping for a kind, every metric that depends on it is Unavailable, and the Sources page offers the names actually seen so an admin can pick.

export const MAPPING_KINDS = [
  "requirement_type", // issue types whose items are requirements/changes that should have test evidence (e.g. Story)
  "test_type", // issue types that are test cases (e.g. Test)
  "test_execution_type", // issue types that are runs/executions of tests (e.g. Test Execution)
  "defect_type", // issue types that are defects (e.g. Bug, Defect Task)
  "release_tracker_type", // issue types that track a release (e.g. Release Tracker)
  "link_tests", // link types meaning "this execution/test covers that issue"
  "link_defect_found", // link types meaning "this defect was found by that test/execution"
  "link_incident", // link types meaning "this defect/issue relates to a production incident"
  "severity_critical", // severity names that count as critical
  "label_production_impact", // labels an administrator accepts as a marker of production impact
  "label_known_accepted", // labels marking a known, accepted defect
] as const;
export type MappingKind = (typeof MAPPING_KINDS)[number];

export type QualityMappings = Record<MappingKind, string[]>;
export const emptyMappings = (): QualityMappings => Object.fromEntries(MAPPING_KINDS.map((k) => [k, []])) as unknown as QualityMappings;

export const norm = (s: string) => s.trim().toLowerCase();

export function validateMappingValue(kind: unknown, value: unknown): { ok: true; kind: MappingKind; value: string } | { ok: false; message: string } {
  if (typeof kind !== "string" || !(MAPPING_KINDS as readonly string[]).includes(kind)) return { ok: false, message: "Unknown mapping kind." };
  if (typeof value !== "string") return { ok: false, message: "A name is required." };
  const v = value.trim();
  if (!v || v.length > 120 || /[\u0000-\u001f<>]/.test(v)) return { ok: false, message: "The name must be 1 to 120 characters without control characters." };
  return { ok: true, kind: kind as MappingKind, value: v };
}

/** The mappings exactly as an administrator saved them in quality_source_mappings (no organisation settings applied). */
export async function loadStoredMappings(): Promise<QualityMappings> {
  const rows = await prisma.qualitySourceMapping.findMany({ orderBy: [{ kind: "asc" }, { value: "asc" }], take: 2000 });
  const out = emptyMappings();
  for (const r of rows) if ((MAPPING_KINDS as readonly string[]).includes(r.kind)) out[r.kind as MappingKind].push(r.value);
  return out;
}

// ---- Organisation settings are the source of truth for what an issue type IS ------------------------------------------------------------
// The organisation already says which Jira issue types are defects, tests and containers (Settings → General). Phase 6 must not keep a second,
// possibly contradictory copy. So:
//   identity  (what a type IS)           comes from the organisation settings: defect, test, container;
//   role      (what Phase 6 does with it) stays a Phase 6 mapping: requirement, test case vs test execution, release tracker;
//   evidence  (what a role proves)       is unchanged: a test execution type never proves a test passed, a defect type never proves an escape.
// A Phase 6 mapping that contradicts the organisation settings is NOT applied to the metrics and is listed as a conflict, never silently honoured.

export type OrgTypes = { defect: string[]; test: string[]; container: string[] };
export const emptyOrgTypes = (): OrgTypes => ({ defect: [], test: [], container: [] });

const list = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim()).filter(Boolean))] : []);

/** performance.defect_issue_type_names + performance.bug_issue_type_names; performance.digest.project.test_issue_types; performance.digest.project.container_issue_types. */
export async function loadOrgTypes(): Promise<OrgTypes> {
  const [defects, bugs, tests, containers] = await Promise.all([
    getSetting(ORG_KEYS.defect),
    getSetting(ORG_KEYS.bug),
    getSetting(ORG_KEYS.test),
    getSetting(ORG_KEYS.container),
  ]);
  return { defect: list([...list(defects), ...list(bugs)]), test: list(tests), container: list(containers) };
}

export type ConflictReason = "not_org_defect_type" | "not_org_test_type" | "not_org_container_type" | "container_as_requirement" | "test_as_requirement" | "defect_as_requirement";
export type MappingConflict = { kind: MappingKind; value: string; reason: ConflictReason; message: string };
export type MappingSource = "settings" | "admin" | "none";

const has = (xs: string[], v: string) => xs.some((x) => norm(x) === norm(v));

/** Why a value may not be saved or applied for a kind, given the organisation's definitions; null when it is consistent. */
export function conflictFor(kind: MappingKind, value: string, org: OrgTypes): { reason: ConflictReason; message: string } | null {
  if (kind === "defect_type" && org.defect.length > 0 && !has(org.defect, value))
    return { reason: "not_org_defect_type", message: `"${value}" is not an organisation defect type. Defect types come from Settings → General (Defect issue-type names and Bug issue-type names); change them there.` };
  if ((kind === "test_type" || kind === "test_execution_type") && org.test.length > 0 && !has(org.test, value))
    return { reason: "not_org_test_type", message: `"${value}" is not an organisation test issue type (Settings → General, project status digest: test issue types). Add it there first.` };
  if (kind === "release_tracker_type" && org.container.length > 0 && !has(org.container, value))
    return { reason: "not_org_container_type", message: `"${value}" is not an organisation container type (Settings → General, project status digest: container issue types), so it cannot be a release tracker.` };
  if (kind === "requirement_type") {
    if (has(org.container, value)) return { reason: "container_as_requirement", message: `"${value}" is a container type in the organisation settings (Epic, Test Plan and the like). Containers are never requirements.` };
    if (has(org.test, value)) return { reason: "test_as_requirement", message: `"${value}" is a test issue type in the organisation settings, so it cannot also be a requirement.` };
    if (has(org.defect, value)) return { reason: "defect_as_requirement", message: `"${value}" is a defect type in the organisation settings, so it cannot also be a requirement.` };
  }
  return null;
}

export type MappingState = { stored: QualityMappings; effective: QualityMappings; org: OrgTypes; conflicts: MappingConflict[]; sources: Record<MappingKind, MappingSource> };

/** Pure: combine what the administrator saved with what the organisation settings define. */
export function resolveMappings(stored: QualityMappings, org: OrgTypes): MappingState {
  const effective = emptyMappings();
  const conflicts: MappingConflict[] = [];
  const sources = Object.fromEntries(MAPPING_KINDS.map((k) => [k, "none"])) as Record<MappingKind, MappingSource>;
  for (const kind of MAPPING_KINDS) {
    if (kind === "defect_type" && org.defect.length > 0) {
      // The organisation's list is authoritative and is the whole list: anything else saved here is a contradiction, shown and not applied.
      effective[kind] = [...org.defect];
      sources[kind] = "settings";
    }
    for (const v of stored[kind]) {
      const c = conflictFor(kind, v, org);
      if (c) conflicts.push({ kind, value: v, ...c });
      else if (!has(effective[kind], v)) effective[kind].push(v);
    }
    if (sources[kind] === "none" && effective[kind].length > 0) sources[kind] = "admin";
  }
  return { stored, effective, org, conflicts, sources };
}

/** What a viewer may be shown of the organisation relationship: restricted viewers get none of it (names across all projects), like the Jira name suggestions. */
export function visibleOrgState(state: MappingState, restricted: boolean): Pick<MappingState, "org" | "conflicts" | "sources"> {
  return restricted ? { org: emptyOrgTypes(), conflicts: [], sources: state.sources } : { org: state.org, conflicts: state.conflicts, sources: state.sources };
}

export async function loadMappingState(): Promise<MappingState> {
  const [stored, org] = await Promise.all([loadStoredMappings(), loadOrgTypes()]);
  return resolveMappings(stored, org);
}

/** What every metric uses: the organisation's definitions plus the consistent Phase 6 roles. */
export async function loadMappings(): Promise<QualityMappings> {
  return (await loadMappingState()).effective;
}

/** True when a name (case-insensitive) is in the mapped list for a kind. An empty list matches nothing. */
export const mapped = (m: QualityMappings, kind: MappingKind, name: string | null | undefined): boolean => !!name && m[kind].some((x) => norm(x) === norm(name));

/** Which metric families a mapping set can support. Used for Unavailable reasons. */
export function mappingGaps(m: QualityMappings): { requirements: string | null; tests: string | null; defects: string | null; escapes: string | null } {
  const need = (kinds: MappingKind[], text: string) => (kinds.every((k) => m[k].length > 0) ? null : text);
  return {
    requirements: need(["requirement_type"], "No issue type is mapped as a requirement."),
    tests: need(["test_execution_type", "link_tests"], "No test execution type and link type are mapped, so test evidence cannot be recognised."),
    defects: need(["defect_type"], "No issue type is mapped as a defect."),
    escapes: need(["defect_type", "link_incident"], "No defect type and incident link type are mapped, so production impact cannot be evidenced from Jira."),
  };
}
