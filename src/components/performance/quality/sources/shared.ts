// Client-side helpers for the Quality Sources screen. Pure: types and logic only, nothing server-side is imported at runtime.

export const DATASETS = ["jira_links", "test_executions", "defects", "history", "test_reports", "test_results"] as const;
export type Dataset = (typeof DATASETS)[number];
export const DATASET_LABEL: Record<Dataset, string> = { jira_links: "Jira links", test_executions: "Test executions", defects: "Defects", history: "Defect history", test_reports: "Test reports", test_results: "Per-test results" };
export const INGEST_DATASETS = ["evidence_refs", "execution_snapshots"] as const;
export type IngestDataset = (typeof INGEST_DATASETS)[number];
export const INGEST_LABEL: Record<IngestDataset, string> = { evidence_refs: "Test evidence and release links (from Jira)", execution_snapshots: "Execution snapshots (from Test Completion Reports)" };
export const MAX_ROW_BUDGET = 200_000;
export const DEFAULT_ROW_BUDGET = 20_000;

export type MappingKind = "requirement_type" | "test_type" | "test_execution_type" | "defect_type" | "release_tracker_type" | "link_tests" | "link_defect_found" | "link_incident" | "severity_critical" | "label_production_impact" | "label_known_accepted";
export type SeenKind = "issueTypes" | "linkTypes" | "severities" | "labels";
/** What an admin is asked and where suggestions come from. */
export const KIND_META: { kind: MappingKind; label: string; help: string; seen: SeenKind }[] = [
  { kind: "requirement_type", label: "Requirement issue types", help: "Issue types whose items should have test evidence (for example Story). Containers, test types and defect types cannot be requirements.", seen: "issueTypes" },
  { kind: "test_type", label: "Test case issue types", help: "Which of the organisation's test issue types are test cases (Settings → General lists the test types; this assigns the role).", seen: "issueTypes" },
  { kind: "test_execution_type", label: "Test execution issue types", help: "Which of the organisation's test issue types are runs of tests. Being a test execution type, or Done, never shows that a test passed.", seen: "issueTypes" },
  { kind: "defect_type", label: "Defect issue types", help: "From Settings → General (Defect issue-type names and Bug issue-type names). A defect type does not show production impact.", seen: "issueTypes" },
  { kind: "release_tracker_type", label: "Release tracker issue types", help: "Which of the organisation's container types track a release. Never linked to a release without an explicit admin link.", seen: "issueTypes" },
  { kind: "link_tests", label: "Link types meaning tests", help: "Link types meaning this test or execution covers that issue.", seen: "linkTypes" },
  { kind: "link_defect_found", label: "Link types meaning defect found", help: "Link types meaning this defect was found by that test or execution.", seen: "linkTypes" },
  { kind: "link_incident", label: "Link types meaning incident", help: "Link types relating an issue to a production incident. Only a suggestion, never counted as an escape.", seen: "linkTypes" },
  { kind: "severity_critical", label: "Critical severities", help: "Severity names that count as critical.", seen: "severities" },
  { kind: "label_production_impact", label: "Production impact labels", help: "Labels you accept as a marker of production impact (a suggestion, not a confirmed escape).", seen: "labels" },
  { kind: "label_known_accepted", label: "Known and accepted labels", help: "Labels marking a known, accepted defect.", seen: "labels" },
];

export type Status = "complete" | "partial" | "failed" | "unavailable" | "none";
export type CoverageRow = { scopeKey: string; dataset: Dataset; status: Status; coveredFrom: string | null; coveredTo: string | null; lastSuccessAt: string | null; lastAttemptAt: string | null; itemCount: number | null; note: string | null; staleHours: number | null };
export type Capability = { dataset: Dataset; label: string; status: "live" | "no_data" | "unavailable"; note: string };
export type Seen = { issueTypes: { name: string; count: number }[]; linkTypes: { name: string; outward: string; count: number }[]; severities: { name: string; count: number }[]; labels: { name: string; count: number }[]; truncated: boolean };
export type RunRow = { id: number; dataset: string; mode: string; status: string; pauseReason: string | null; rowBudget: number; counters: Record<string, unknown> | null; lastError: string | null; startedAt: string; heartbeatAt: string; finishedAt: string | null };
export type MappingSource = "settings" | "admin" | "none";
export type OrgTypes = { defect: string[]; test: string[]; container: string[] };
export type MappingConflict = { kind: MappingKind; value: string; reason: string; message: string };

export type ClassificationView = {
  settingsHref: string;
  types: { typeName: string; issues: number; identity: string; roles: string[]; warning: string | null }[];
  requirementDefault: string[];
  projectPolicies: { projectKey: string; include: string[]; exclude: string[]; basis: string }[];
  conflicts: string[];
  policyVersion: string;
};

export type SourcesPayload = {
  mappings: Record<MappingKind, string[]>; gaps: Record<"requirements" | "tests" | "defects" | "escapes", string | null>;
  seen: Seen; seenRestricted: boolean; coverage: CoverageRow[]; runs: RunRow[]; capabilities: Capability[];
  ingestion: { enabled: boolean; canIngest: boolean }; canConfigure: boolean; reportsVisible: boolean;
  /** Where each kind comes from, the organisation's own type definitions, and Phase 6 mappings that contradict them (not applied). */
  mappingSources?: Record<MappingKind, MappingSource>; org?: OrgTypes; conflicts?: MappingConflict[];
  /** The shared Jira classification (unrestricted viewers only; null for a restricted viewer). */
  classification?: ClassificationView | null;
};

export const CARD = "rounded-xl border border-slate-200 bg-white p-5 shadow-sm";
export const INPUT = "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500";
export const BTN = "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 disabled:cursor-not-allowed disabled:opacity-50";
export const BTN_PRIMARY = "rounded-lg border border-blue-700 bg-blue-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 disabled:cursor-not-allowed disabled:opacity-50";
export const TH = "px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-500";
export const TD = "px-3 py-2 align-top text-sm text-slate-700";

export const STATUS_LABEL: Record<Status, string> = { complete: "Complete", partial: "Partial", failed: "Failed", unavailable: "Unavailable", none: "Unknown (never materialised)" };
export const STATUS_STYLE: Record<Status, string> = {
  complete: "border-emerald-300 bg-emerald-50 text-emerald-800", partial: "border-amber-300 bg-amber-50 text-amber-800", failed: "border-red-300 bg-red-50 text-red-800",
  unavailable: "border-slate-300 bg-slate-100 text-slate-700", none: "border-slate-300 bg-white text-slate-600",
};
export const CAP_LABEL: Record<Capability["status"], string> = { live: "Live", no_data: "Live, no data yet", unavailable: "Unavailable (contract only)" };
export const CAP_STYLE: Record<Capability["status"], string> = { live: "border-emerald-300 bg-emerald-50 text-emerald-800", no_data: "border-amber-300 bg-amber-50 text-amber-800", unavailable: "border-slate-300 bg-slate-100 text-slate-700" };

export type ApiResult<T> = { ok: true; data: T } | { ok: false; message: string; status: number };
export async function api<T>(url: string, init?: { method: "GET" | "POST" | "PATCH" | "DELETE"; body?: unknown }): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, { method: init?.method ?? "GET", cache: "no-store", headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined, body: init?.body !== undefined ? JSON.stringify(init.body) : undefined });
    const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string };
    if (!res.ok || body.success === false) return { ok: false, status: res.status, message: body.message ?? (res.status === 404 ? "This service is not available." : "Something went wrong. Please try again.") };
    return { ok: true, data: body as T };
  } catch {
    return { ok: false, status: 0, message: "Network error. Please try again." };
  }
}

export const fmtDateTime = (iso: string | null | undefined): string => (iso ? new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC" : "-");
export function staleText(h: number | null): string {
  if (h === null) return "Never succeeded";
  if (h < 1) return "under an hour ago";
  if (h < 48) return `${Math.round(h)} hours ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** Suggestions for one kind: names seen in Jira that are not mapped yet (case-insensitive), most used first. */
export function suggestionsFor(kind: MappingKind, seen: Seen, mapped: string[]): { name: string; count: number; hint?: string }[] {
  const meta = KIND_META.find((k) => k.kind === kind);
  if (!meta) return [];
  const have = new Set(mapped.map((x) => x.trim().toLowerCase()));
  const list = meta.seen === "linkTypes" ? seen.linkTypes.map((l) => ({ name: l.name, count: l.count, hint: l.outward || undefined })) : (seen[meta.seen] as { name: string; count: number }[]).map((x) => ({ ...x }));
  return list.filter((x) => !have.has(x.name.trim().toLowerCase()));
}

export function validateName(v: string): string | null {
  const t = v.trim();
  if (!t) return "Enter a name.";
  if (t.length > 120) return "The name can be at most 120 characters.";
  if (/[\u0000-\u001f<>]/.test(t)) return "The name cannot contain control characters or angle brackets.";
  return null;
}

export type IngestForm = { dataset: IngestDataset; rowBudget: string };
export function validateIngestForm(f: IngestForm): string[] {
  const p: string[] = [];
  if (!(INGEST_DATASETS as readonly string[]).includes(f.dataset)) p.push("Choose a dataset.");
  if (!/^\d+$/.test(f.rowBudget.trim()) || Number(f.rowBudget) < 1 || Number(f.rowBudget) > MAX_ROW_BUDGET) p.push(`The row budget must be a whole number from 1 to ${MAX_ROW_BUDGET}.`);
  return p;
}
export const ingestPayload = (f: IngestForm, mode: "dry_run" | "execute") => ({ dataset: f.dataset, mode, rowBudget: Number(f.rowBudget) });

export function runActions(status: string): ("pause" | "stop" | "resume")[] {
  if (status === "running") return ["pause", "stop"];
  if (status === "paused") return ["resume", "stop"];
  return [];
}
