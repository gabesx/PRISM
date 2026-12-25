// PRISM (Pull Request Integration & Review Management), Phase A: GitHub App foundation. Pure constants: no database, no cookies, safe anywhere.

/**
 * Global capabilities. They say what a person may DO in PRISM, never WHICH repositories: that is scope.ts (every onboarded repository of an active
 * installation, for everyone). Everyone the catalogue lets through holds all three (lib/permissions.ts); `prism_manage` administers the integration.
 */
export const PRISM_CAPABILITIES = ["prism_access", "prism_comment", "prism_manage"] as const;
export type PrismCapability = (typeof PRISM_CAPABILITIES)[number];

export const GRANT_LEVELS = ["viewer", "commenter"] as const;
export type GrantLevel = (typeof GRANT_LEVELS)[number];

export const REPOSITORY_STATUSES = ["discovered", "onboarded", "disabled", "removed"] as const;
export type RepositoryStatus = (typeof REPOSITORY_STATUSES)[number];

/** The one GitHub API host PRISM talks to. Fixed in code: never read from settings, a request or the environment (no proxying, no SSRF). */
export const GITHUB_API_URL = "https://api.github.com";
/** The web address of GitHub, used only to build links a person can click (never requested by the server). */
export const GITHUB_WEB_URL = "https://github.com";

/** Phase A is read-only: the installation may hold exactly this. Any other permission, or a higher level, turns the health check red. */
const PHASE_A_EXPECTED_PERMISSIONS: Readonly<Record<string, string>> = { metadata: "read" };

/**
 * Phase B (pull request sync) is read-only too: Phase A's set plus Pull requests, Checks and Commit statuses, each read. Nothing else is approved
 * except the read-only extras health.ts accepts (Contents, Artifact metadata): no Issues, Members, Administration or any write level. An installation must hold EXACTLY one of the two sets (see health.ts).
 */
const PHASE_B_EXPECTED_PERMISSIONS: Readonly<Record<string, string>> = { metadata: "read", pull_requests: "read", checks: "read", statuses: "read" };
export const APPROVED_PERMISSION_SETS = { A: PHASE_A_EXPECTED_PERMISSIONS, B: PHASE_B_EXPECTED_PERMISSIONS } as const;
export type PermissionSetName = keyof typeof APPROVED_PERMISSION_SETS;

/** The permissions requested when minting an installation token: the least the work needs, whatever the installation itself holds. */
export const PHASE_A_TOKEN_PERMISSIONS = { metadata: "read" } as const;
export const PHASE_B_TOKEN_PERMISSIONS = { metadata: "read", pull_requests: "read", checks: "read", statuses: "read" } as const;

/** Webhook events Phase A accepts. Anything else is not stored and not processed. */
const INSTALLATION_EVENTS = ["ping", "installation", "installation_repositories"] as const;
/** Pull request events: accepted only while pull request sync is switched on. They carry no content here, only "this pull request changed". */
const PULL_REQUEST_EVENTS = ["pull_request", "pull_request_review", "pull_request_review_comment", "pull_request_review_thread", "issue_comment", "check_run", "check_suite", "status"] as const;
export const ACCEPTED_EVENTS = [...INSTALLATION_EVENTS, ...PULL_REQUEST_EVENTS] as const;
export type AcceptedEvent = (typeof ACCEPTED_EVENTS)[number];
export const isPullRequestEvent = (e: string): boolean => (PULL_REQUEST_EVENTS as readonly string[]).includes(e);

/** A webhook body larger than this is refused (413) before it is hashed or stored. Phase A events are a few kilobytes. */
export const MAX_WEBHOOK_BYTES = 1_048_576;
/** How long a worker may hold a delivery before another worker may take it over (the first one is presumed dead). */
export const LEASE_MS = 5 * 60_000;
/** A delivery is attempted at most this many times, then it stays `failed` for a person to look at. */
export const MAX_DELIVERY_ATTEMPTS = 5;
/** Processed and failed deliveries are deleted after this many days (the minimised payload only holds repository names and ids). */
export const DELIVERY_RETENTION_DAYS = 30;
/** A repository list longer than this is treated as incomplete: nothing is marked removed on the strength of it. */
export const MAX_REPOSITORY_PAGES = 20;

export const PRISM_ENABLED_KEY = "prism.enabled";
/** Pull request synchronisation switch. Off by default; it only works once the installation holds the Phase B permissions. */
export const PRISM_SYNC_ENABLED_KEY = "prism.sync_enabled";

// ---- Phase B synchronisation tuning ----
/** Closed pull requests are backfilled when updated within this many days; every open pull request is always backfilled. */
export const BACKFILL_CLOSED_DAYS = 180;
/** Pull requests read per GraphQL page. Kept small because each carries reviews, labels, people and the check rollup. */
export const SYNC_PAGE_SIZE = 25;
/** GitHub requests one run (one repository, one pass) may make before it pauses and lets the next tick continue. */
export const SYNC_REQUEST_BUDGET = 120;
/**
 * GitHub requests the pass of one minute may make, all repositories together. An installation may make 5,000 an hour: this leaves over a quarter of them for
 * the hourly pass and for people opening pull requests.
 */
export const MINUTE_REQUEST_BUDGET = 60;
/** The part of it kept for unfinished backfills, so that a long queue cannot hold them up (nor they the queue). One request lists SYNC_PAGE_SIZE pull requests. */
export const MINUTE_BACKFILL_BUDGET = 20;
/** The minute pass starts no more refreshes after this long, so it is over before the next one is due. */
export const MINUTE_DRAIN_MS = 30_000;
/** Pull requests refreshed from the queue per worker pass. */
export const QUEUE_BATCH = 8;
export const QUEUE_LEASE_MS = 5 * 60_000;
export const QUEUE_MAX_ATTEMPTS = 6;
/** A burst of webhook events for one pull request is collapsed by waiting this long before the refresh is due. */
export const QUEUE_DEBOUNCE_MS = 5_000;
/** An incremental pass re-reads this far back past its last pass, to cover late and out-of-order changes. */
export const INCREMENTAL_OVERLAP_MS = 10 * 60_000;
/** A full sweep of the open pull requests runs when the last one is older than this. */
export const SWEEP_INTERVAL_MS = 23 * 3_600_000;
/** Pull request data is purged this many days after its repository became disabled or removed. */
export const PURGE_AFTER_DAYS = 30;
/** Sync run history is kept this many days. */
export const SYNC_RUN_RETENTION_DAYS = 30;
/** "Refresh from GitHub" on one pull request does nothing again until this long after its last refresh. */
export const REFRESH_COOLDOWN_MS = 60_000;
/** Stored text limits (GitHub's own comment limit is 65,536 characters). */
export const MAX_TEXT = 65_536;
export const PRISM_ACCOUNT_KEY = "prism.github.account_login";

/** A GitHub numeric id as it travels through PRISM (a BigInt in the database, a decimal string everywhere else). */
export const GITHUB_ID = /^[1-9][0-9]{0,18}$/;
export const isGithubId = (v: unknown): v is string => typeof v === "string" && GITHUB_ID.test(v);
