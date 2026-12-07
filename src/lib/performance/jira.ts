import { getAllSettings, getSetting } from "@/lib/settings";
import { DESCRIPTION_FIELD, descriptionToText } from "./adf";
import type { PerfConfig } from "./config";
import { isExcludedStatus } from "./issues";
import { liveSearchJql, type JiraDateField } from "./jiraJql";
import { ATLASSIAN_URL_MESSAGE, isAtlassianSiteUrl } from "./atlassianUrl";

// Jira custom-field IDs (PRD §11) — instance-specific, editable in
// Settings → General → Jira custom fields; these are the defaults.
export type JiraFieldMap = {
  storyPoints: string;
  storyPointEstimate: string;
  sprint: string;
  tester: string;
  owner: string;
  engineer: string;
  severity: string;
  actualStart: string;
  actualEnd: string;
  service: string; // may be "" when unconfigured
  epicLink: string;
};

export async function getJiraFieldIds(): Promise<JiraFieldMap> {
  const s = await getAllSettings();
  const pick = (key: string, fallback: string) => {
    const v = String(s[key] ?? "").trim();
    return v || fallback;
  };
  return {
    storyPoints: pick("jira.field_story_points", "customfield_10029"),
    storyPointEstimate: pick("jira.field_story_point_estimate", "customfield_10016"),
    sprint: pick("jira.field_sprint", "customfield_10020"),
    tester: pick("jira.field_tester", "customfield_10042"),
    owner: pick("jira.field_owner", "customfield_10048"),
    engineer: pick("jira.field_engineer", "customfield_10265"),
    severity: pick("jira.field_severity", "customfield_10069"),
    actualStart: pick("jira.field_actual_start", "customfield_10008"),
    actualEnd: pick("jira.field_actual_end", "customfield_10009"),
    service: pick("jira.field_service", ""),
    epicLink: pick("jira.field_epic_link", "customfield_10014"),
  };
}

const SEARCH_PAGE_SIZE = 100;
// Safety valve only — paginate to exhaustion, but never past 100k issues.
// (The old 5k cap silently truncated semester syncs and skewed every metric.)
const MAX_SEARCH_PAGES = 1000;
const REQUEST_TIMEOUT_MS = 60_000;

// Retry/backoff for transient failures (rate limits, momentary 5xx, network
// blips) — previously a single failed call anywhere in a sync aborted the
// whole run. Non-retryable statuses (401/403/404/400 etc.) are returned
// as-is on the first try; callers already check `res.ok`.
const MAX_FETCH_RETRIES = 4;
const RETRY_BASE_DELAY_MS = 500;
const RETRY_MAX_DELAY_MS = 8_000;

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

/** Honors `Retry-After` (seconds, or an HTTP date) when Jira sends one. */
function retryAfterMs(res: Response): number | null {
  const header = res.headers.get("retry-after");
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

function backoffDelayMs(attempt: number): number {
  const cap = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** attempt);
  return cap / 2 + Math.random() * (cap / 2); // full jitter over the lower half
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export type JiraCreds = { url: string; email: string; token: string };

export async function getJiraCreds(): Promise<JiraCreds | null> {
  const enabled = await getSetting<boolean>("jira.enabled");
  const url = String((await getSetting<string>("jira.url")) ?? "").replace(/\/+$/, "");
  const email = String((await getSetting<string>("jira.username")) ?? "").trim();
  const token = String((await getSetting<string>("jira.api_token")) ?? "").trim();
  if (!enabled || !url || !email || !token) return null;
  return { url, email, token };
}

export async function jiraFetch(
  creds: JiraCreds,
  path: string,
  init?: RequestInit
): Promise<Response> {
  if (!isAtlassianSiteUrl(creds.url)) throw new Error(ATLASSIAN_URL_MESSAGE);
  const auth = Buffer.from(`${creds.email}:${creds.token}`).toString("base64");
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`${creds.url}${path}`, {
        ...init,
        headers: {
          Authorization: `Basic ${auth}`,
          Accept: "application/json",
          "Content-Type": "application/json",
          ...init?.headers,
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (attempt >= MAX_FETCH_RETRIES || !isRetryableStatus(res.status)) return res;
      const delay = (res.status === 429 ? retryAfterMs(res) : null) ?? backoffDelayMs(attempt);
      console.warn(`[jira] ${res.status} on ${path} — retrying in ${Math.round(delay)}ms (attempt ${attempt + 1})`);
      await sleep(delay);
    } catch (error) {
      if (attempt >= MAX_FETCH_RETRIES) throw error;
      const delay = backoffDelayMs(attempt);
      console.warn(`[jira] request error on ${path} — retrying in ${Math.round(delay)}ms (attempt ${attempt + 1}):`, error);
      await sleep(delay);
    }
  }
}

/** Verify credentials against /myself; returns the display name or throws. */
export async function testJiraConnection(creds: JiraCreds): Promise<string> {
  const res = await jiraFetch(creds, "/rest/api/3/myself");
  if (!res.ok) throw new Error(`Jira responded ${res.status}`);
  const me = await res.json();
  return me.displayName ?? me.emailAddress ?? "connected";
}

// ---- Atlassian Teams (admin.atlassian.com/o/{orgId}/teams) ----
// Served by the Teams Public API on the site gateway; needs the org ID plus
// the site's cloudId ("siteId") — Atlassian made siteId mandatory on this
// API and resolving it from jira.url avoids a separate setting for it.

export type AtlassianTeam = { id: string; name: string; description: string | null };
export type AtlassianTeamMember = {
  accountId: string;
  displayName: string;
  email: string | null;
  active: boolean;
};

/** Resolves the site's cloudId from its URL — required by the Teams Public API as `siteId`. */
async function getSiteId(creds: JiraCreds): Promise<string> {
  const res = await jiraFetch(creds, "/_edge/tenant_info");
  if (!res.ok) throw new Error(`Could not resolve Atlassian site ID (${res.status})`);
  const data = await res.json();
  if (!data.cloudId) throw new Error("Atlassian site ID (cloudId) missing from tenant_info response");
  return data.cloudId as string;
}

/** List the organization's Atlassian Teams (used to prefill the squad roster). */
export async function fetchAtlassianTeams(
  creds: JiraCreds,
  orgId: string
): Promise<AtlassianTeam[]> {
  const siteId = await getSiteId(creds);
  const out: AtlassianTeam[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 40; page++) {
    const qs = new URLSearchParams({ size: "50", siteId });
    if (cursor) qs.set("cursor", cursor);
    const res = await jiraFetch(
      creds,
      `/gateway/api/public/teams/v1/org/${encodeURIComponent(orgId)}/teams?${qs}`
    );
    if (!res.ok) throw new Error(`Atlassian Teams list failed (${res.status}): ${await res.text()}`);
    const data = await res.json();
    const entities = data.entities ?? data.values ?? [];
    for (const t of entities) {
      const id = t.teamId ?? t.id;
      const name = t.displayName ?? t.name;
      if (id && name) out.push({ id, name, description: t.description ?? null });
    }
    cursor = data.cursor ?? null;
    if (!cursor || entities.length === 0) break;
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Resolve account IDs to display names via Jira's bulk user endpoint. */
async function resolveAccountNames(
  creds: JiraCreds,
  accountIds: string[]
): Promise<Map<string, { displayName: string; email: string | null; active: boolean }>> {
  const out = new Map<string, { displayName: string; email: string | null; active: boolean }>();
  for (let at = 0; at < accountIds.length; at += 50) {
    const chunk = accountIds.slice(at, at + 50);
    const params = chunk.map((id) => `accountId=${encodeURIComponent(id)}`).join("&");
    const res = await jiraFetch(creds, `/rest/api/3/user/bulk?maxResults=50&${params}`);
    if (!res.ok) throw new Error(`Jira bulk user lookup failed (${res.status})`);
    const data = await res.json();
    for (const u of data.values ?? []) {
      if (u.accountId) {
        out.set(u.accountId, {
          displayName: u.displayName ?? u.accountId,
          email: typeof u.emailAddress === "string" && u.emailAddress.trim() ? u.emailAddress.trim() : null,
          active: u.active ?? true,
        });
      }
    }
  }
  return out;
}

/** Members of an Atlassian Team, with display names resolved. */
export async function fetchAtlassianTeamMembers(
  creds: JiraCreds,
  orgId: string,
  teamId: string
): Promise<AtlassianTeamMember[]> {
  const siteId = await getSiteId(creds);
  const ids: string[] = [];
  let after: string | null = null;
  for (let page = 0; page < 40; page++) {
    const qs = new URLSearchParams({ siteId });
    const res = await jiraFetch(
      creds,
      `/gateway/api/public/teams/v1/org/${encodeURIComponent(orgId)}/teams/${encodeURIComponent(teamId)}/members?${qs}`,
      { method: "POST", body: JSON.stringify({ first: 50, ...(after ? { after } : {}) }) }
    );
    if (!res.ok) throw new Error(`Atlassian Team members failed (${res.status}): ${await res.text()}`);
    const data = await res.json();
    const results = data.results ?? [];
    for (const m of results) if (m.accountId) ids.push(m.accountId);
    const pageInfo = data.pageInfo ?? {};
    if (!pageInfo.hasNextPage || results.length === 0 || !pageInfo.endCursor) break;
    after = pageInfo.endCursor;
  }
  const names = await resolveAccountNames(creds, ids);
  return ids.map((id) => ({
    accountId: id,
    displayName: names.get(id)?.displayName ?? id,
    email: names.get(id)?.email ?? null,
    active: names.get(id)?.active ?? true,
  }));
}

type JiraUserField = { accountId?: string; displayName?: string } | null;

export type LiveJiraIssue = {
  key: string;
  summary: string | null;
  created: string | null;
  updated: string | null;
  resolutiondate: string | null;
  issueTypeName: string | null;
  statusName: string;
  statusCategoryKey: string | null;
  priorityName: string | null;
  severityName: string | null;
  projectKey: string | null;
  assignee: JiraUserField;
  reporter: JiraUserField;
  tester: JiraUserField;
  owner: JiraUserField;
  engineer: JiraUserField;
  storyPoints: number | null;
  storyPointEstimate: number | null;
  sprints: string[];
  actualStart: string | null;
  actualEnd: string | null;
  dueDate: string | null;
  service: string | null;
  parentKey: string | null;
  parentSummary: string | null;
  parentType: string | null;
  labels: string[];
  /**
   * Plain-text description, ADF flattened. `undefined` = the field was not requested/returned (so nothing is known and
   * nothing must be written); `""` = Jira has no description. Only the sync and the description backfill request it.
   */
  description?: string;
  rawLinks: RawIssueLink[];
  /** Jira's numeric issue id (a string in the response). Parsed from the response the sync already receives. */
  jiraIssueId?: string | null;
  /** Full sprint objects (id, state, dates, board, goal) from the sprint field, when Jira returns objects. */
  sprintMeta?: SprintMeta[];
  /** fixVersions, present only when the metadata capture asked for that field. */
  fixVersions?: FixVersionMeta[];
};

// One Jira `issuelinks` entry, from the perspective of the issue it was read
// from: `direction: "outward"` means this issue is the outward/"blocker" side
// of the relationship (uses `type.outward` toward `counterpartKey`);
// "inward" means this issue is the inward/"blocked" side (uses `type.inward`
// toward `counterpartKey`). Canonicalized into a `fromKey`/`toKey` edge by
// the sync layer, which sees both sides independently as different issues
// get synced.
export type RawIssueLink = {
  linkType: string;
  outwardLabel: string;
  inwardLabel: string;
  direction: "outward" | "inward";
  counterpartKey: string;
};

/** Issue linking can be disabled per-project/instance, so `raw` may be
 * missing or malformed — skip entries that don't carry a usable type + key. */
function parseIssueLinks(raw: unknown): RawIssueLink[] {
  if (!Array.isArray(raw)) return [];
  const out: RawIssueLink[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as { type?: { name?: unknown; outward?: unknown; inward?: unknown }; outwardIssue?: { key?: unknown }; inwardIssue?: { key?: unknown } };
    const linkType = typeof e.type?.name === "string" ? e.type.name : null;
    const outwardLabel = typeof e.type?.outward === "string" ? e.type.outward : null;
    const inwardLabel = typeof e.type?.inward === "string" ? e.type.inward : null;
    if (!linkType || !outwardLabel || !inwardLabel) continue;
    const outwardKey = typeof e.outwardIssue?.key === "string" ? e.outwardIssue.key : null;
    const inwardKey = typeof e.inwardIssue?.key === "string" ? e.inwardIssue.key : null;
    if (outwardKey) {
      out.push({ linkType, outwardLabel, inwardLabel, direction: "outward", counterpartKey: outwardKey });
    } else if (inwardKey) {
      out.push({ linkType, outwardLabel, inwardLabel, direction: "inward", counterpartKey: inwardKey });
    }
  }
  return out;
}

function person(v: unknown): JiraUserField {
  if (v && typeof v === "object" && ("accountId" in v || "displayName" in v)) {
    return v as JiraUserField;
  }
  return null;
}

/** Read a Jira select/option custom field's label (`{ value }` or `{ name }`). */
function selectValue(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "object") {
    const o = v as { value?: unknown; name?: unknown };
    const label = (typeof o.value === "string" && o.value) || (typeof o.name === "string" && o.name);
    return label ? String(label).trim() : null;
  }
  return null;
}

function sprintNames(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((s) => (s && typeof s === "object" && "name" in s ? String(s.name) : typeof s === "string" ? s : null))
    .filter((s): s is string => !!s);
}

/** One sprint as Jira describes it. Future sprints have no dates. */
export type SprintMeta = {
  id: number;
  name: string;
  state: "future" | "active" | "closed";
  boardId: number | null;
  goal: string | null;
  startDate: string | null;
  endDate: string | null;
  completeDate: string | null;
};

const SPRINT_STATES = new Set(["future", "active", "closed"]);
const isoOrNull = (v: unknown): string | null => {
  if (typeof v !== "string" || v.trim() === "") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
const wholeNumber = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n >= 0 && n <= 2_147_483_647 ? n : null;
};

/**
 * The sprint objects in a sprint field. An entry that is not an object, has no usable id or name, or carries a state Jira does not
 * define is skipped (it never becomes a row); the same sprint listed twice is returned once. Dates are normalised to UTC ISO strings.
 */
export function parseSprintMeta(v: unknown): SprintMeta[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<number>();
  const out: SprintMeta[] = [];
  for (const entry of v) {
    if (!entry || typeof entry !== "object") continue;
    const o = entry as Record<string, unknown>;
    const id = wholeNumber(o.id);
    const name = typeof o.name === "string" ? o.name.trim() : "";
    const state = typeof o.state === "string" ? o.state.trim().toLowerCase() : "";
    if (id === null || !name || !SPRINT_STATES.has(state) || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name,
      state: state as SprintMeta["state"],
      boardId: wholeNumber(o.boardId ?? o.originBoardId),
      goal: typeof o.goal === "string" && o.goal.trim() ? o.goal.trim() : null,
      startDate: isoOrNull(o.startDate),
      endDate: isoOrNull(o.endDate),
      completeDate: isoOrNull(o.completeDate),
    });
  }
  return out;
}

/** An issue's fixVersions entry. The id is Jira's version id; a release date is a calendar date (no time). */
export type FixVersionMeta = { id: number; name: string; released: boolean; archived: boolean; releaseDate: string | null };

const ymdOrNull = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v.slice(0, 10)) && !Number.isNaN(Date.parse(v.slice(0, 10))) ? v.slice(0, 10) : null);

export function parseFixVersions(v: unknown): FixVersionMeta[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<number>();
  const out: FixVersionMeta[] = [];
  for (const entry of v) {
    if (!entry || typeof entry !== "object") continue;
    const o = entry as Record<string, unknown>;
    const id = wholeNumber(o.id);
    const name = typeof o.name === "string" ? o.name.trim() : "";
    if (id === null || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name, released: o.released === true, archived: o.archived === true, releaseDate: ymdOrNull(o.releaseDate) });
  }
  return out;
}

/** A version as the project versions endpoint describes it (more complete than an issue's fixVersions entry). */
export type ProjectVersionMeta = FixVersionMeta & { projectId: number | null; startDate: string | null };

export function parseProjectVersions(v: unknown): ProjectVersionMeta[] {
  if (!Array.isArray(v)) return [];
  const base = parseFixVersions(v);
  const byId = new Map((v as Record<string, unknown>[]).filter((e) => e && typeof e === "object").map((e) => [wholeNumber(e.id), e]));
  return base.map((b) => {
    const raw = byId.get(b.id) ?? {};
    return { ...b, projectId: wholeNumber(raw.projectId), startDate: ymdOrNull(raw.startDate) };
  });
}

export type LiveSearchResult = { issues: LiveJiraIssue[]; truncated: boolean };

/**
 * PRD read-path mode 1 — query Jira directly via JQL (§6.12 mirrored;
 * open-ended when end_date is null). `dateField` picks the JQL date filter:
 * "created" for full pulls, "updated" for incremental syncs (where `start`
 * may be a relative JQL value like "-45m"). Paginates to exhaustion;
 * `truncated: true` means the safety cap was hit and results are incomplete.
 */
export type FetchLiveIssuesOptions = {
  /** Resume pagination from a checkpointed `nextPageToken` instead of page 1 —
   * lets a retried full/incremental sync skip pages it already ingested. */
  resumeToken?: string | null;
  /** Called after each page is parsed, with that page's issues and the token
   * for the page after it (null on the last page). Lets a caller ingest and
   * checkpoint per page instead of only after the whole (possibly
   * 100k-issue) result has been buffered. */
  onPage?: (pageIssues: LiveJiraIssue[], nextPageToken: string | null) => Promise<void>;
  /** Extra fields to request on top of the usual ones. Left unset, the request is exactly what it always was. */
  extraFields?: string[];
};

// `parent`/`labels` are standard fields; custom-field ids (incl. service/epic
// link) come from the map. Drop blanks (e.g. unconfigured service) and
// dedupe. Shared by every `/search/jql` caller (the date-scoped sync paths
// and the raw-JQL tool below) so they can never drift apart on which fields
// (incl. `issuelinks`) get requested.
/** The usual field list, plus any extras. With no extras the very same list comes back, so nothing about the request changes. */
function withExtraFields(base: string[], extra?: string[]): string[] {
  return extra && extra.length > 0 ? [...new Set([...base, ...extra])] : base;
}

function buildSearchFields(F: JiraFieldMap): string[] {
  return [
    ...new Set(
      [
        "summary", "created", "updated", "resolutiondate", "duedate", "issuetype", "status",
        "priority", "project", "assignee", "reporter", "parent", "labels", "issuelinks",
        ...Object.values(F),
      ].filter(Boolean)
    ),
  ];
}

// Maps one raw `/search/jql` result entry into `LiveJiraIssue`. Shared by
// every caller of that endpoint for the same reason as `buildSearchFields`.
function mapSearchIssue(issue: { id?: unknown; key: string; fields?: Record<string, unknown> }, F: JiraFieldMap): LiveJiraIssue {
  const f = (issue.fields ?? {}) as Record<string, unknown> & {
    summary?: string; created?: string; updated?: string; resolutiondate?: string;
    issuetype?: { name?: string }; status?: { name?: string; statusCategory?: { key?: string } };
    priority?: { name?: string }; project?: { key?: string }; assignee?: unknown; reporter?: unknown;
    duedate?: string; labels?: unknown;
    parent?: { key?: string; fields?: { summary?: string; issuetype?: { name?: string } } };
  };
  return {
    key: issue.key,
    summary: f.summary ?? null,
    created: f.created ?? null,
    updated: f.updated ?? null,
    resolutiondate: f.resolutiondate ?? null,
    issueTypeName: f.issuetype?.name ?? null,
    statusName: f.status?.name ?? "Unknown Status",
    statusCategoryKey: f.status?.statusCategory?.key ?? null,
    priorityName: f.priority?.name ?? null,
    severityName: selectValue(f[F.severity]),
    projectKey: f.project?.key ?? null,
    assignee: person(f.assignee),
    reporter: person(f.reporter),
    tester: person(f[F.tester]),
    owner: person(f[F.owner]),
    engineer: person(f[F.engineer]),
    storyPoints: typeof f[F.storyPoints] === "number" ? (f[F.storyPoints] as number) : null,
    storyPointEstimate:
      typeof f[F.storyPointEstimate] === "number" ? (f[F.storyPointEstimate] as number) : null,
    sprints: sprintNames(f[F.sprint]),
    actualStart: (f[F.actualStart] as string | undefined) ?? null,
    actualEnd: (f[F.actualEnd] as string | undefined) ?? null,
    dueDate: f.duedate ?? null,
    service: F.service ? selectValue(f[F.service]) : null,
    // Epic Link (company-managed, a string key) wins; else the standard
    // parent (team-managed / sub-tasks), which also carries summary + type.
    parentKey:
      (typeof f[F.epicLink] === "string" ? (f[F.epicLink] as string) : null) ??
      f.parent?.key ??
      null,
    parentSummary: f.parent?.fields?.summary ?? null,
    parentType: f.parent?.fields?.issuetype?.name ?? (typeof f[F.epicLink] === "string" ? "Epic" : null),
    labels: Array.isArray(f.labels) ? (f.labels as unknown[]).filter((l): l is string => typeof l === "string") : [],
    rawLinks: parseIssueLinks(f.issuelinks),
    // Present only when the caller asked for `description` (see DESCRIPTION_FIELD); absent must stay "unknown", not "empty".
    ...("description" in f ? { description: descriptionToText(f.description) } : {}),
    jiraIssueId: typeof issue.id === "string" && /^\d+$/.test(issue.id) ? issue.id : null,
    sprintMeta: parseSprintMeta(f[F.sprint]),
    fixVersions: parseFixVersions(f.fixVersions),
  };
}

export async function fetchLiveIssues(
  creds: JiraCreds,
  start: string,
  end: string | null,
  dateField: JiraDateField = "created",
  opts?: FetchLiveIssuesOptions
): Promise<LiveSearchResult> {
  // "activity" is a deliberately WIDE fetch (created OR updated OR resolved),
  // not §6.12 itself: §6.12 scopes on created_date and only falls back to
  // updated/resolved when it is missing. `inDateScope` applies that narrower
  // rule to whatever comes back, so this must stay a superset of it — never
  // narrower. "created"/"updated" stay single-field for the sync paths
  // (full / incremental).
  const jql = liveSearchJql(start, end, dateField);
  const F = await getJiraFieldIds();
  const fields = withExtraFields(buildSearchFields(F), opts?.extraFields);

  const out: LiveJiraIssue[] = [];
  let nextPageToken: string | null = opts?.resumeToken ?? null;
  for (let page = 0; page < MAX_SEARCH_PAGES; page++) {
    const res = await jiraFetch(creds, "/rest/api/3/search/jql", {
      method: "POST",
      body: JSON.stringify({
        jql,
        fields,
        maxResults: SEARCH_PAGE_SIZE,
        ...(nextPageToken ? { nextPageToken } : {}),
      }),
    });
    if (!res.ok) throw new Error(`Jira search failed (${res.status}): ${await res.text()}`);
    const data = await res.json();
    const pageIssues: LiveJiraIssue[] = (data.issues ?? []).map((issue: { id?: unknown; key: string; fields?: Record<string, unknown> }) =>
      mapSearchIssue(issue, F)
    );
    out.push(...pageIssues);
    nextPageToken = data.nextPageToken ?? null;
    if (opts?.onPage) await opts.onPage(pageIssues, nextPageToken);
    if (!nextPageToken || (data.issues ?? []).length === 0) {
      return { issues: out, truncated: false };
    }
  }
  console.warn(
    `Jira search hit the ${MAX_SEARCH_PAGES * SEARCH_PAGE_SIZE}-issue safety cap — results truncated (jql: ${jql})`
  );
  return { issues: out, truncated: true };
}

export type RawJqlPage = { issues: LiveJiraIssue[]; nextPageToken: string | null };

/**
 * Single-page fetch against a caller-supplied JQL string, verbatim — no
 * `liveSearchJql()` construction. Used by the admin "custom JQL" sync tool,
 * which drives its own one-page-per-request batching loop rather than
 * paginating to exhaustion internally like `fetchLiveIssues` does.
 */
export async function fetchRawJqlPage(
  creds: JiraCreds,
  jql: string,
  opts: { maxResults: number; pageToken: string | null; extraFields?: string[] }
): Promise<RawJqlPage> {
  const F = await getJiraFieldIds();
  const res = await jiraFetch(creds, "/rest/api/3/search/jql", {
    method: "POST",
    body: JSON.stringify({
      jql,
      fields: withExtraFields(buildSearchFields(F), opts.extraFields),
      maxResults: opts.maxResults,
      ...(opts.pageToken ? { nextPageToken: opts.pageToken } : {}),
    }),
  });
  if (!res.ok) throw new Error(`Jira search failed (${res.status}): ${await res.text()}`);
  const data = await res.json();
  const issues: LiveJiraIssue[] = (data.issues ?? []).map((issue: { id?: unknown; key: string; fields?: Record<string, unknown> }) =>
    mapSearchIssue(issue, F)
  );
  return { issues, nextPageToken: data.nextPageToken ?? null };
}

const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

/**
 * Descriptions (flattened to text) for specific issue keys, requesting only that one field. Keys Jira does not return
 * (deleted, moved, no permission) are simply absent from the map — the caller decides what that means.
 * Keys are validated before they are placed in JQL.
 */
export async function fetchDescriptionsByKeys(creds: JiraCreds, keys: string[]): Promise<Map<string, string>> {
  const valid = [...new Set(keys.filter((k) => ISSUE_KEY.test(k)))];
  const out = new Map<string, string>();
  if (valid.length === 0) return out;
  const jql = `issuekey in (${valid.map((k) => `"${k}"`).join(",")})`;
  let nextPageToken: string | null = null;
  for (let page = 0; page < 20; page++) {
    const res = await jiraFetch(creds, "/rest/api/3/search/jql", {
      method: "POST",
      body: JSON.stringify({
        jql,
        fields: [DESCRIPTION_FIELD],
        maxResults: Math.min(100, valid.length),
        ...(nextPageToken ? { nextPageToken } : {}),
      }),
    });
    if (!res.ok) throw new Error(`Jira description fetch failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
    const data = await res.json();
    for (const issue of (data.issues ?? []) as { key?: string; fields?: Record<string, unknown> }[]) {
      if (typeof issue.key === "string") out.set(issue.key, descriptionToText(issue.fields?.description));
    }
    nextPageToken = data.nextPageToken ?? null;
    if (!nextPageToken || (data.issues ?? []).length === 0) break;
  }
  return out;
}

/**
 * Fast approximate match count for a JQL string, via Jira's dedicated
 * count endpoint (introduced alongside the cursor-based `/search/jql`
 * endpoint, which no longer returns a `total`). Exact path/response shape
 * unverified against a live instance — degrades to `null` ("count
 * unavailable") on any failure rather than throwing, since this only backs
 * a preview/progress-bar denominator, never a real sync decision.
 */
export async function fetchJqlApproximateCount(creds: JiraCreds, jql: string): Promise<number | null> {
  try {
    const res = await jiraFetch(creds, "/rest/api/3/search/approximate-count", {
      method: "POST",
      body: JSON.stringify({ jql }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data.count === "number" ? data.count : null;
  } catch {
    return null;
  }
}

export type JiraStatusDef = { referenceId: string; name: string; categoryKey: string | null };

/** All statuses defined on the Jira instance (id → name → category). */
export async function fetchJiraStatuses(creds: JiraCreds): Promise<JiraStatusDef[]> {
  const res = await jiraFetch(creds, "/rest/api/3/status");
  if (!res.ok) throw new Error(`Jira status list failed (${res.status})`);
  const data = await res.json();
  if (!Array.isArray(data)) return [];
  return data
    .filter((s) => s?.id && s?.name)
    .map((s) => ({
      referenceId: String(s.id),
      name: String(s.name),
      categoryKey: s.statusCategory?.key ?? null,
    }));
}

export type StatusLogEntry = { from: string | null; to: string; at: string; seconds: number | null };

/**
 * PRD §6.11 priority 2 — walk the issue changelog, summing wall-clock time in
 * in-progress statuses, and emit status_log entries. `seconds` on an entry is
 * the time spent in the `from` status before this transition.
 */
export async function fetchChangelogDurations(
  creds: JiraCreds,
  issueKey: string,
  issueCreatedIso: string | null,
  cfg: PerfConfig
): Promise<{ inProgressSeconds: number | null; statusLog: StatusLogEntry[] }> {
  type Transition = { at: string; from: string | null; to: string };
  const transitions: Transition[] = [];
  let startAt = 0;
  for (let page = 0; page < 20; page++) {
    const res = await jiraFetch(
      creds,
      `/rest/api/3/issue/${encodeURIComponent(issueKey)}/changelog?startAt=${startAt}&maxResults=100`
    );
    if (res.status === 404) {
      return { inProgressSeconds: null, statusLog: [] };
    }
    if (!res.ok) throw new Error(`Changelog fetch failed (${res.status}) for ${issueKey}`);
    const data = await res.json();
    for (const history of data.values ?? []) {
      for (const item of history.items ?? []) {
        if (item.field === "status") {
          transitions.push({
            at: history.created,
            from: item.fromString ?? null,
            to: item.toString ?? "Unknown Status",
          });
        }
      }
    }
    startAt += (data.values ?? []).length;
    if (data.isLast || (data.values ?? []).length === 0) break;
  }
  return inProgressFromTransitions(transitions, issueCreatedIso, cfg);
}

/** Whether a status name counts as In Progress under the configured name patterns (excluded statuses never do). */
export function isInProgressStatus(status: string | null, cfg: PerfConfig): boolean {
  if (!status || isExcludedStatus(status, cfg)) return false;
  const lower = status.toLowerCase();
  return cfg.inProgressStatusNamePatterns.some((p) => lower.includes(p.replace(/%/g, "").toLowerCase()));
}

/**
 * Time an issue spent In Progress, from its status transitions (the Jira changelog, or the copy of it kept in
 * jira_issue_field_events). `at` is an ISO timestamp. Same rule for both sources: the time before the first
 * transition counts from creation, and a still-open in-progress interval runs to `now`.
 */
export function inProgressFromTransitions(
  transitions: { at: string; from: string | null; to: string }[],
  issueCreatedIso: string | null,
  cfg: PerfConfig,
  now: number = Date.now(),
  /** Status the issue had before any recorded change. Used only when `transitions` is empty (the issue never changed status). */
  initialStatus: string | null = null
): { inProgressSeconds: number | null; statusLog: StatusLogEntry[]; /** the issue is in an in-progress status right now (its last interval is open) */ active: boolean } {
  // Sort on the instant, not the text: two spellings of one instant (Z vs +07:00) or of different offsets must order by time.
  // Array.sort is stable, so events with the same instant keep the order they came in (history id, then item index).
  transitions = [...transitions].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  const isInProgress = (status: string | null): boolean => isInProgressStatus(status, cfg);

  let total = 0;
  const log: StatusLogEntry[] = [];
  // interval before the first transition (initial status, from issue creation)
  let prevAt = issueCreatedIso;
  let prevStatus: string | null = transitions[0]?.from ?? initialStatus;
  for (const t of transitions) {
    let seconds: number | null = null;
    if (prevAt) {
      const s = Math.round((new Date(t.at).getTime() - new Date(prevAt).getTime()) / 1000);
      seconds = s > 0 ? s : null;
      if (seconds && isInProgress(prevStatus)) total += seconds;
    }
    log.push({ from: t.from, to: t.to, at: t.at, seconds });
    prevAt = t.at;
    prevStatus = t.to;
  }
  // open interval: still sitting in an in-progress status now
  const active = isInProgress(prevStatus);
  if (prevAt && active) {
    const s = Math.round((now - new Date(prevAt).getTime()) / 1000);
    if (s > 0) total += s;
  }
  return { inProgressSeconds: total > 0 ? total : null, statusLog: log, active };
}

export const CHANGELOG_ISSUE_CAP = 100; // bound the per-request Jira fan-out
const CHANGELOG_CONCURRENCY = 5;

export type ChangelogResolution = {
  inProgressSeconds: number | null;
  statusLog: StatusLogEntry[];
};

/**
 * Resolve changelog durations for a batch of issues with bounded concurrency
 * (§6.11 priority 2). Per PRD, an issue whose changelog yields nothing falls
 * back to its stored duration; fetch failures degrade the same way.
 */
export async function resolveChangelogDurations(
  creds: JiraCreds,
  items: { issueKey: string; createdIso: string | null; fallbackSeconds: number | null }[],
  cfg: PerfConfig
): Promise<Map<string, ChangelogResolution>> {
  const out = new Map<string, ChangelogResolution>();
  const queue = [...items];
  const workers = Array.from({ length: CHANGELOG_CONCURRENCY }, async () => {
    for (;;) {
      const item = queue.shift();
      if (!item) return;
      try {
        const r = await fetchChangelogDurations(creds, item.issueKey, item.createdIso, cfg);
        out.set(item.issueKey, {
          inProgressSeconds: r.inProgressSeconds ?? item.fallbackSeconds,
          statusLog: r.statusLog,
        });
      } catch (error) {
        console.warn(`Changelog resolution failed for ${item.issueKey}:`, error);
        out.set(item.issueKey, { inProgressSeconds: item.fallbackSeconds, statusLog: [] });
      }
    }
  });
  await Promise.all(workers);
  return out;
}
