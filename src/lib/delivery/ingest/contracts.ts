import type { Dataset } from "../types";

// Provider-agnostic ingestion contracts (Phase 5A-2).
//
// WHAT IS LIVE, WHAT IS NOT (do not claim more than this):
//   LIVE          github                 pull_requests, commits, pipelines (GitHub Actions), deployments (GitHub Deployments API)
//   CONTRACT-ONLY gitlab                 registered stub, every dataset returns Unavailable
//   CONTRACT-ONLY jenkins                registered stub, pipelines returns Unavailable
//   CONTRACT-ONLY generic_deployment     registered stub (any CD tool that is not the GitHub Deployments API), deployments returns Unavailable
//   CONTRACT-ONLY jira_incidents         registered stub, incidents returns Unavailable
//   CONTRACT-ONLY pagerduty              registered stub, incidents returns Unavailable
// There is no incident source at all today: an incident is never inferred from a CI failure. A contract-only adapter performs no network
// request, stores no delivery rows, and makes the runner write coverage status "unavailable" with the adapter's reason.
//
// Every normalized record carries a stable external id and the SOURCE timestamps (never the ingestion time).

export type ProviderId = "github" | "gitlab" | "jenkins" | "generic_deployment" | "jira_incidents" | "pagerduty";

export type AdapterRepo = { id: number; fullName: string; provider: string };
export type Window = { from: Date; to: Date }; // half-open [from, to)

/** The typed "this source cannot supply that" result. Never an empty list: an empty list would read as "nothing happened". */
export type Unavailable = { available: false; provider: ProviderId; dataset: Dataset; reason: string };
export const unavailable = (provider: ProviderId, dataset: Dataset, reason: string): Unavailable => ({ available: false, provider, dataset, reason });
export const isUnavailable = (x: unknown): x is Unavailable => !!x && typeof x === "object" && (x as { available?: unknown }).available === false;

export type DatasetCapability = { supplies: string[]; cannotSupply: string[] };
/** What an adapter can and cannot supply, declared explicitly so nothing is assumed. */
export type ProviderCapabilities = {
  provider: ProviderId;
  /** true only for GitHub. */
  live: boolean;
  summary: string;
  datasets: Partial<Record<Dataset, DatasetCapability>>;
};

// ---------------------------------------------------------------------------------------------------------------- normalized records

export type PrEventKind = "opened" | "ready_for_review" | "review_requested" | "review_submitted" | "commented" | "merged" | "closed" | "reopened";
export type NormalizedPrEvent = {
  kind: PrEventKind;
  /** Stable per event: the provider's node id, or a fixed id (`opened`, `merged`) for events that can occur once. */
  externalId: string;
  actorHandle: string | null;
  actorIsBot: boolean;
  reviewState: "approved" | "changes_requested" | "commented" | "dismissed" | null;
  occurredAt: Date;
};
export type NormalizedCommit = { sha: string; authoredAt: Date | null; committedAt: Date; authorHandle: string | null; subject: string | null };
export type NormalizedPullRequest = {
  number: number;
  externalId: string;
  title: string | null;
  authorHandle: string | null;
  state: "open" | "closed" | "merged";
  isDraft: boolean | null;
  baseBranch: string | null;
  /** Head branch name: used only for Jira key extraction, not stored on the PR row. */
  headBranch: string | null;
  headSha: string | null;
  mergeCommitSha: string | null;
  additions: number | null;
  deletions: number | null;
  changedFiles: number | null;
  createdAt: Date;
  mergedAt: Date | null;
  closedAt: Date | null;
  sourceUpdatedAt: Date;
  /** observed = provider fields only; reconstructed = at least one event was rebuilt from other fields. */
  evidence: "observed" | "reconstructed";
  events: NormalizedPrEvent[];
  /** The PR's first commits (capped). Never contains the merge commit. */
  commits: NormalizedCommit[];
  /** Nested connections that were cut off by the cap (empty = nothing truncated). */
  truncated: string[];
};
export type NormalizedJob = { externalId: string; name: string; status: string; conclusion: string | null; createdAt: Date | null; startedAt: Date | null; completedAt: Date | null };
export type NormalizedPipelineRun = {
  externalId: string;
  runAttempt: number;
  workflowName: string | null;
  event: string | null;
  branch: string | null;
  headSha: string | null;
  status: "queued" | "in_progress" | "completed";
  conclusion: string | null;
  createdAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
  jobs: NormalizedJob[];
};
export type DeploymentState = "queued" | "pending" | "in_progress" | "success" | "failure" | "error" | "inactive";
export type NormalizedDeploymentStatus = { externalId: string; state: DeploymentState; occurredAt: Date };
export type NormalizedDeployment = {
  provider: string;
  externalId: string;
  environmentRaw: string;
  sha: string;
  ref: string | null;
  createdAt: Date;
  statuses: NormalizedDeploymentStatus[];
};
export type NormalizedIncident = {
  source: string; externalId: string; service: string | null; title: string | null; severity: string | null;
  status: "open" | "acknowledged" | "resolved"; openedAt: Date; resolvedAt: Date | null;
  events: Array<{ kind: "opened" | "acknowledged" | "severity_changed" | "mitigated" | "resolved" | "reopened"; externalId: string; occurredAt: Date }>;
};

// ---------------------------------------------------------------------------------------------------------------- adapter interfaces

export type PageResult<T> = {
  items: T[];
  /** null = the walk is finished. */
  nextCursor: string | null;
  /** Earliest source timestamp seen on a newest-first walk; lets the runner say how far back coverage reaches. */
  oldestAt: Date | null;
  /** Human-readable notes for anything cut off (nested connections, result caps). Non-empty => coverage cannot be "complete". */
  incomplete: string[];
};
export type Plan = { estimatedItems: number | null; estimatedRequests: number | null; note: string; requests: number };

/** C is the provider's own request client (GitHub: GithubClient). The runner owns it and its request budget. */
export interface DatasetAdapter<T, C = unknown> {
  readonly provider: ProviderId;
  readonly dataset: Dataset;
  readonly capabilities: ProviderCapabilities;
  readonly live: boolean;
  /** Count/plan only: at most ONE cheap request. */
  plan(client: C, repo: AdapterRepo, window: Window): Promise<Plan | Unavailable>;
  fetchPage(client: C, repo: AdapterRepo, window: Window, cursor: string | null): Promise<PageResult<T> | Unavailable>;
  /** Optional per-item detail (a run's attempts and jobs, a deployment's statuses). One item may expand to several (one per run attempt).
   *  Called one item at a time so pause/stop can act between items. */
  expand?(client: C, repo: AdapterRepo, item: T): Promise<{ items: T[]; incomplete: string[] } | Unavailable>;
}
export type PullRequestAdapter<C = unknown> = DatasetAdapter<NormalizedPullRequest, C>; // PRs carry lifecycle events, reviews and commits
export type CommitAdapter<C = unknown> = DatasetAdapter<NormalizedCommit, C>;
export type PipelineAdapter<C = unknown> = DatasetAdapter<NormalizedPipelineRun, C>; // runs + attempts + jobs
export interface DeploymentAdapter<C = unknown> extends DatasetAdapter<NormalizedDeployment, C> {
  /** Commits reachable from head but not base (compare_range evidence, reconstructed). Capped; `truncated` says when the cap cut it. */
  compare(client: C, repo: AdapterRepo, base: string, head: string): Promise<{ commits: NormalizedCommit[]; truncated: boolean } | Unavailable>;
}
export type IncidentAdapter<C = unknown> = DatasetAdapter<NormalizedIncident, C>;
