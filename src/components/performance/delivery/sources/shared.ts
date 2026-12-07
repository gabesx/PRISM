// Client-side helpers for the Delivery Sources screen. Pure: types and logic only, nothing server-side is imported at runtime.

export type Dataset = "pull_requests" | "commits" | "pipelines" | "deployments" | "incidents";
export const DATASETS: Dataset[] = ["pull_requests", "commits", "pipelines", "deployments", "incidents"];
export const DATASET_LABEL: Record<Dataset, string> = { pull_requests: "Pull requests", commits: "Commits", pipelines: "Pipelines (Actions)", deployments: "Deployments", incidents: "Incidents" };
export const INGEST_DATASETS: Dataset[] = ["pull_requests", "commits", "pipelines", "deployments"];

export type Cell = { dataset: Dataset; status: "complete" | "partial" | "failed" | "unavailable" | "none"; coveredFrom: string | null; coveredTo: string | null; lastSuccessAt: string | null; lastAttemptAt: string | null; itemCount: number; note: string | null; staleHours: number | null };
export type MappingBrief = { id: number; squad: string; effectiveFrom: string; effectiveTo: string | null };
export type RepoRow = { id: number; fullName: string; provider: string; archived: boolean; squad: string | null; current: MappingBrief | null; upcoming: MappingBrief | null; coverage: Cell[] };
export type EnvConfig = { production: string[]; nonProduction: string[] };
export type SeenEnv = { name: string; deployments: number; classification: "production" | "non_production" | "unknown" };
export type MatrixRow = { provider: string; label: string; cells: { dataset: Dataset; status: "live" | "contract_only" | "unavailable"; note: string }[] };
export type SourcesPayload = {
  repositories: RepoRow[]; page: number; pageSize: number; total: number;
  totals: { visibleRepositories: number; unmappedRepositories: number };
  sourceCoverage: (Cell & { source: string })[];
  ingestion: { enabled: boolean; canIngest: boolean };
  canConfigure: boolean; squads: string[];
  environments: { config: EnvConfig; seen: SeenEnv[]; seenTruncated: boolean; note: string };
  matrix: MatrixRow[]; incidentSourceConnected: boolean;
};
export type IncidentLink = { deploymentId: number; repository: string; environment: string; createdAt: string; sha: string; evidence: string; qualifying: boolean; attributionNote?: string | null; attributedAt?: string | null; attributedByUserId?: number | null };
export type Candidate = { deploymentId: number; repositoryId: number; environment: string; createdAt: string; sha: string; label: "time_window_candidate"; qualifying: false };
export type IncidentRow = { id: number; source: string; externalId: string; title: string | null; severity: string | null; status: string; openedAt: string; resolvedAt: string | null; repositoryId: number | null; repository: string | null; links: IncidentLink[]; candidates: Candidate[]; candidateNote: string | null };
export type IncidentsPayload = { incidents: IncidentRow[]; page: number; pageSize: number; total: number; incidentSourceConnected: boolean };
export type RunRow = { id: number; dataset: string; repositoryId: number | null; mode: string; status: string; windowFrom: string; windowTo: string; requestBudget: number; counters?: Record<string, unknown>; lastError?: string | null; startedAt: string };

export const CARD = "rounded-xl border border-slate-200 bg-white p-5 shadow-sm";
export const INPUT = "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500";
export const BTN = "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 disabled:cursor-not-allowed disabled:opacity-50";
export const BTN_PRIMARY = "rounded-lg border border-blue-700 bg-blue-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 disabled:cursor-not-allowed disabled:opacity-50";
export const TH = "px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-500";
export const TD = "px-3 py-2 align-top text-sm text-slate-700";

export type ApiResult<T> = { ok: true; data: T } | { ok: false; message: string; status: number };

/** One fetch wrapper: the server's message is surfaced verbatim; a missing endpoint (404) or network failure becomes a readable message. */
export async function api<T>(url: string, init?: { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown }): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, { method: init?.method ?? "GET", cache: "no-store", headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined, body: init?.body !== undefined ? JSON.stringify(init.body) : undefined });
    const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string };
    if (!res.ok || body.success === false) return { ok: false, status: res.status, message: body.message ?? (res.status === 404 ? "This service is not available." : "Something went wrong. Please try again.") };
    return { ok: true, data: body as T };
  } catch {
    return { ok: false, status: 0, message: "Network error. Please try again." };
  }
}

export const fmtDate = (ymd: string | null | undefined): string => (ymd ? new Date(`${ymd.slice(0, 10)}T00:00:00.000Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "-");
export const fmtDateTime = (iso: string | null | undefined): string => (iso ? new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC" : "-");

export const STATUS_LABEL: Record<Cell["status"], string> = { complete: "Complete", partial: "Partial", failed: "Failed", unavailable: "Unavailable", none: "Unknown (never fetched)" };
export const STATUS_STYLE: Record<Cell["status"], string> = {
  complete: "border-emerald-200 bg-emerald-50 text-emerald-800",
  partial: "border-amber-200 bg-amber-50 text-amber-800",
  failed: "border-red-300 bg-red-100 text-red-800",
  unavailable: "border-dashed border-slate-400 bg-slate-100 text-slate-600",
  none: "border-dashed border-slate-400 bg-slate-100 text-slate-600",
};
export const MATRIX_LABEL = { live: "Live", contract_only: "Contract only", unavailable: "Unavailable" } as const;
export const MATRIX_STYLE = { live: "border-emerald-200 bg-emerald-50 text-emerald-800", contract_only: "border-amber-200 bg-amber-50 text-amber-800", unavailable: "border-dashed border-slate-400 bg-slate-100 text-slate-600" } as const;

export function staleText(h: number | null): string {
  if (h === null) return "Never succeeded";
  if (h < 1) return "under 1 h ago";
  if (h < 48) return `${Math.round(h)} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

// ---------- mapping form ----------

export type MappingForm = { repositoryId: number; squad: string; effectiveFrom: string };
export const isYmd = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(new Date(`${s}T00:00:00.000Z`).getTime()) && new Date(`${s}T00:00:00.000Z`).toISOString().slice(0, 10) === s;
export function validateMappingForm(f: MappingForm, squads: string[]): string[] {
  const out: string[] = [];
  if (!f.squad) out.push("Choose a squad.");
  else if (!squads.includes(f.squad)) out.push("Choose a squad from the list.");
  if (!isYmd(f.effectiveFrom)) out.push("Enter a valid effective-from date.");
  return out;
}
export const mappingPayload = (f: MappingForm) => ({ repositoryId: f.repositoryId, squad: f.squad, effectiveFrom: f.effectiveFrom });

// ---------- environments ----------

const norm = (s: string) => s.trim().toLowerCase();
export type EnvTarget = "production" | "nonProduction" | "unknown";
/** Moves one name to a class (or removes it). Never classifies anything by itself. */
export function classifyName(cfg: EnvConfig, name: string, to: EnvTarget): EnvConfig {
  const n = norm(name);
  const production = cfg.production.filter((x) => x !== n), nonProduction = cfg.nonProduction.filter((x) => x !== n);
  if (to === "production" && n) production.push(n);
  if (to === "nonProduction" && n) nonProduction.push(n);
  return { production, nonProduction };
}
export function validateEnvName(cfg: EnvConfig, name: string): string | null {
  const n = norm(name);
  if (!n) return "Enter an environment name.";
  if (n.length > 120 || /[\u0000-\u001f]/.test(name)) return "That name is not valid.";
  if (cfg.production.length + cfg.nonProduction.length >= 100) return "Too many names are listed.";
  return null;
}
export const envChanged = (a: EnvConfig, b: EnvConfig) => JSON.stringify([[...a.production].sort(), [...a.nonProduction].sort()]) !== JSON.stringify([[...b.production].sort(), [...b.nonProduction].sort()]);
export const classOf = (cfg: EnvConfig, name: string): "production" | "non_production" | "unknown" => (cfg.production.includes(norm(name)) ? "production" : cfg.nonProduction.includes(norm(name)) ? "non_production" : "unknown");

// ---------- ingestion form ----------

export type IngestForm = { dataset: Dataset; repositoryId: number | null; from: string; to: string; mode: "dry_run" | "execute"; requestBudget: string };
export function validateIngestForm(f: IngestForm, today: string): string[] {
  const out: string[] = [];
  if (!INGEST_DATASETS.includes(f.dataset)) out.push("Choose a dataset that GitHub provides.");
  if (f.repositoryId === null) out.push("Choose a repository.");
  if (!isYmd(f.from) || !isYmd(f.to)) out.push("Enter valid from and to dates.");
  else {
    if (f.to < f.from) out.push("The end date is before the start date.");
    else if ((new Date(`${f.to}T00:00:00.000Z`).getTime() - new Date(`${f.from}T00:00:00.000Z`).getTime()) / 86_400_000 + 1 > 366) out.push("The period can be at most 366 days.");
    if (f.to > today) out.push("The end date cannot be in the future.");
  }
  const b = Number(f.requestBudget);
  if (!/^\d+$/.test(f.requestBudget.trim()) || !Number.isInteger(b) || b < 1 || b > 5000) out.push("The request budget must be a whole number from 1 to 5000.");
  return out;
}
export const ingestPayload = (f: IngestForm) => ({ dataset: f.dataset, repositoryId: f.repositoryId, from: f.from, to: f.to, mode: f.mode, requestBudget: Number(f.requestBudget) });

/** Which actions make sense for a run in a given state. */
export function runActions(status: string): ("pause" | "stop" | "resume")[] {
  if (status === "running") return ["pause", "stop"];
  if (status === "paused") return ["resume", "stop"];
  return [];
}
