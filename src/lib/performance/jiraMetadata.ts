import { syncDb } from "@/lib/db";
import { getSetting, setSetting } from "@/lib/settings";
import { fetchRawJqlPage, jiraFetch, parseProjectVersions, type FixVersionMeta, type JiraCreds, type LiveJiraIssue, type ProjectVersionMeta, type SprintMeta } from "./jira";

// Stage 3A: keep the sprint and version metadata Jira already sends with each issue. Strictly additive and OFF by default
// (jira.capture_sprint_metadata). With the flag off nothing here runs: no extra field is requested, no extra request is made, and
// no row is written. With it on:
//  - one transaction per page of issues, so a page is stored completely or not at all;
//  - every write is an upsert keyed on Jira's own ids, so a repeat changes nothing but "last seen";
//  - a failure is logged and never reaches the sync: the page's issue keys go on a retry list that the next run works through,
//    with a fixed ceiling on how many extra requests it may make.
// Membership is stored as "what Jira reported at the latest capture". A pair that is no longer reported is kept, marked not current,
// with the time the capture NOTICED (not the time it happened); real timestamps are Stage 3B.

export const CAPTURE_FLAG_KEY = "jira.capture_sprint_metadata";
// Both retry queues live in the settings table, so they survive a restart or a redeploy (they are durable), and both are bounded.
export const PENDING_KEYS_SETTING = "jira.metadata_pending_keys";
export const PENDING_VERSION_PROJECTS_SETTING = "jira.metadata_pending_version_projects";
export const EXTRA_FIELDS = ["fixVersions"] as const;
export const MAX_VERSION_PROJECTS_PER_RUN = 25;
export const MAX_RETRY_PAGES_PER_RUN = 3;
export const RETRY_PAGE_SIZE = 100;
export const MAX_PENDING_KEYS = 2000;
export const MAX_PENDING_VERSION_PROJECTS = 200;
/** An issue Jira answers for but does not return this many times is given up on (deleted, moved out of reach, or not visible). */
export const MAX_RETRY_ATTEMPTS = 3;
const PROJECT_KEY = /^[A-Za-z][A-Za-z0-9_]{1,19}$/;

export type MetadataStats = {
  issuesSeen: number;
  issuesWithoutId: number;
  pagesCaptured: number;
  pagesFailed: number;
  sprintsUpserted: number;
  sprintLinksUpserted: number;
  versionsFromIssues: number;
  versionLinksUpserted: number;
  versionProjectRequests: number;
  versionProjectsFailed: number;
  versionProjectsSkipped: number;
  versionsUpserted: number;
  versionRequestMs: number;
  retriedIssues: number;
  retryRequests: number;
  /** Retry entries Jira kept not returning; given up after MAX_RETRY_ATTEMPTS, and counted here rather than silently dropped. */
  retryAbandoned: number;
  pendingKeys: number;
  /** Failed keys that did not fit in the bounded retry queue. Their metadata is NOT captured until the issue changes again. */
  keysDropped: number;
  /** Projects whose versions were requested but answered 429 after the client's own retries. */
  versionRateLimited: number;
  /** Projects carried to the next run (over the per-run ceiling, or failed). */
  versionProjectsCarried: number;
  /** True when some project's versions were not fetched this run. Version coverage is then incomplete, and the log says so. */
  versionCoveragePartial: boolean;
};

export const emptyMetadataStats = (): MetadataStats => ({
  issuesSeen: 0, issuesWithoutId: 0, pagesCaptured: 0, pagesFailed: 0, sprintsUpserted: 0, sprintLinksUpserted: 0, versionsFromIssues: 0,
  versionLinksUpserted: 0, versionProjectRequests: 0, versionProjectsFailed: 0, versionProjectsSkipped: 0, versionsUpserted: 0, versionRequestMs: 0,
  retriedIssues: 0, retryRequests: 0, retryAbandoned: 0, pendingKeys: 0, keysDropped: 0, versionRateLimited: 0, versionProjectsCarried: 0, versionCoveragePartial: false,
});

type PendingKey = { k: string; a: number };
const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,49}-\d{1,9}$/;

/** What the retry queue setting holds, read defensively: anything that is not a valid issue key is ignored. Strings are accepted too. */
export function readPendingKeys(stored: unknown): PendingKey[] {
  if (!Array.isArray(stored)) return [];
  const out = new Map<string, PendingKey>();
  for (const e of stored) {
    const k = typeof e === "string" ? e : e && typeof e === "object" && typeof (e as PendingKey).k === "string" ? (e as PendingKey).k : null;
    if (!k || !ISSUE_KEY.test(k)) continue;
    const a = e && typeof e === "object" && Number.isInteger((e as PendingKey).a) && (e as PendingKey).a >= 0 ? Math.min((e as PendingKey).a, MAX_RETRY_ATTEMPTS) : 0;
    if (!out.has(k)) out.set(k, { k, a });
  }
  return [...out.values()];
}

export function readPendingProjects(stored: unknown): string[] {
  return Array.isArray(stored) ? [...new Set(stored.filter((p): p is string => typeof p === "string" && PROJECT_KEY.test(p)))] : [];
}

/** Only an explicit `true` turns capture on: a missing, corrupt or non-boolean setting is off. */
export async function isMetadataCaptureEnabled(): Promise<boolean> {
  try {
    return (await getSetting<unknown>(CAPTURE_FLAG_KEY)) === true;
  } catch {
    return false;
  }
}

// ---------- what one page of issues turns into (pure, so it can be tested without a database) ----------

export type PagePayload = {
  identities: { id: string; key: string; project: string | null }[];
  sprints: { id: number; board_id: number | null; name: string; state: string; goal: string | null; start_at: string | null; end_at: string | null; complete_at: string | null }[];
  sprintPairs: { issue_id: string; sprint_id: number }[];
  versions: { id: number; project_key: string; name: string; released: boolean; archived: boolean; release_date: string | null }[];
  versionPairs: { issue_id: string; version_id: number }[];
  issueIds: string[];
  withoutId: number;
};

export function buildPagePayload(issues: LiveJiraIssue[]): PagePayload {
  const identities = new Map<string, PagePayload["identities"][number]>();
  const sprints = new Map<number, SprintMeta>();
  const versions = new Map<number, { v: FixVersionMeta; project: string }>();
  const sprintPairs = new Map<string, { issue_id: string; sprint_id: number }>();
  const versionPairs = new Map<string, { issue_id: string; version_id: number }>();
  let withoutId = 0;
  for (const issue of issues) {
    const id = issue.jiraIssueId;
    if (!id || !/^\d+$/.test(id)) {
      withoutId += 1;
      continue;
    }
    // The same issue twice in a page keeps the later copy, for its links as well.
    identities.set(id, { id, key: issue.key, project: issue.projectKey });
    for (const k of [...sprintPairs.keys()]) if (k.startsWith(`${id}:`)) sprintPairs.delete(k);
    for (const k of [...versionPairs.keys()]) if (k.startsWith(`${id}:`)) versionPairs.delete(k);
    for (const sp of issue.sprintMeta ?? []) {
      sprints.set(sp.id, sp);
      sprintPairs.set(`${id}:${sp.id}`, { issue_id: id, sprint_id: sp.id });
    }
    for (const v of issue.fixVersions ?? []) {
      if (!versions.has(v.id)) versions.set(v.id, { v, project: issue.projectKey ?? "" });
      else versions.set(v.id, { v, project: versions.get(v.id)!.project || issue.projectKey || "" });
      versionPairs.set(`${id}:${v.id}`, { issue_id: id, version_id: v.id });
    }
  }
  return {
    identities: [...identities.values()],
    sprints: [...sprints.values()].map((s) => ({ id: s.id, board_id: s.boardId, name: s.name, state: s.state, goal: s.goal, start_at: s.startDate, end_at: s.endDate, complete_at: s.completeDate })),
    sprintPairs: [...sprintPairs.values()],
    versions: [...versions.values()].map(({ v, project }) => ({ id: v.id, project_key: project, name: v.name, released: v.released, archived: v.archived, release_date: v.releaseDate })),
    versionPairs: [...versionPairs.values()],
    issueIds: [...identities.keys()],
    withoutId,
  };
}

type Db = ReturnType<typeof syncDb>;
type Tx = Parameters<Parameters<Db["$transaction"]>[0]>[0];

/** Writes one page's payload. Call inside a transaction. Returns the number of rows each upsert touched. */
export async function writePagePayload(tx: Tx, p: PagePayload, now: Date) {
  const counts = { sprints: 0, sprintLinks: 0, versions: 0, versionLinks: 0 };
  if (p.issueIds.length === 0) return counts;
  await tx.$executeRaw`
    INSERT INTO jira_issue_identity (jira_issue_id, issue_key, project_key, first_seen_at, last_seen_at)
    SELECT t.id::bigint, t.key, t.project, ${now}, ${now}
    FROM jsonb_to_recordset(${JSON.stringify(p.identities)}::jsonb) AS t(id text, key text, project text)
    ON CONFLICT (jira_issue_id) DO UPDATE SET issue_key = EXCLUDED.issue_key, project_key = EXCLUDED.project_key, last_seen_at = EXCLUDED.last_seen_at`;

  if (p.sprints.length > 0) {
    counts.sprints = await tx.$executeRaw`
      INSERT INTO jira_sprints (jira_sprint_id, board_id, name, state, goal, start_at, end_at, complete_at, first_seen_at, last_seen_at)
      SELECT t.id, t.board_id, t.name, t.state, t.goal, t.start_at::timestamptz, t.end_at::timestamptz, t.complete_at::timestamptz, ${now}, ${now}
      FROM jsonb_to_recordset(${JSON.stringify(p.sprints)}::jsonb) AS t(id int, board_id int, name text, state text, goal text, start_at text, end_at text, complete_at text)
      ON CONFLICT (jira_sprint_id) DO UPDATE SET board_id = EXCLUDED.board_id, name = EXCLUDED.name, state = EXCLUDED.state, goal = EXCLUDED.goal,
        start_at = EXCLUDED.start_at, end_at = EXCLUDED.end_at, complete_at = EXCLUDED.complete_at, last_seen_at = EXCLUDED.last_seen_at`;
  }
  if (p.sprintPairs.length > 0) {
    counts.sprintLinks = await tx.$executeRaw`
      INSERT INTO jira_issue_sprints (jira_issue_id, jira_sprint_id, is_current, first_seen_at, last_seen_at, left_seen_at)
      SELECT t.issue_id::bigint, t.sprint_id, true, ${now}, ${now}, NULL
      FROM jsonb_to_recordset(${JSON.stringify(p.sprintPairs)}::jsonb) AS t(issue_id text, sprint_id int)
      ON CONFLICT (jira_issue_id, jira_sprint_id) DO UPDATE SET is_current = true, last_seen_at = EXCLUDED.last_seen_at, left_seen_at = NULL`;
  }
  // Pairs the page no longer reports for these issues: kept, marked not current, with the time this capture noticed.
  await tx.$executeRaw`
    UPDATE jira_issue_sprints s SET is_current = false, left_seen_at = ${now}
    WHERE s.is_current
      AND s.jira_issue_id IN (SELECT i::bigint FROM jsonb_array_elements_text(${JSON.stringify(p.issueIds)}::jsonb) AS i)
      AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(${JSON.stringify(p.sprintPairs)}::jsonb) AS d(issue_id text, sprint_id int)
                      WHERE d.issue_id::bigint = s.jira_issue_id AND d.sprint_id = s.jira_sprint_id)`;

  if (p.versions.length > 0) {
    // From an issue, only what an issue's fixVersions entry carries; the project, start date and project id are not overwritten.
    counts.versions = await tx.$executeRaw`
      INSERT INTO jira_versions (jira_version_id, project_key, name, released, archived, release_date, first_seen_at, last_seen_at)
      SELECT t.id, t.project_key, t.name, t.released, t.archived, t.release_date::date, ${now}, ${now}
      FROM jsonb_to_recordset(${JSON.stringify(p.versions)}::jsonb) AS t(id int, project_key text, name text, released boolean, archived boolean, release_date text)
      ON CONFLICT (jira_version_id) DO UPDATE SET name = EXCLUDED.name, released = EXCLUDED.released, archived = EXCLUDED.archived,
        release_date = EXCLUDED.release_date, last_seen_at = EXCLUDED.last_seen_at`;
  }
  if (p.versionPairs.length > 0) {
    counts.versionLinks = await tx.$executeRaw`
      INSERT INTO jira_issue_versions (jira_issue_id, jira_version_id, is_current, first_seen_at, last_seen_at, left_seen_at)
      SELECT t.issue_id::bigint, t.version_id, true, ${now}, ${now}, NULL
      FROM jsonb_to_recordset(${JSON.stringify(p.versionPairs)}::jsonb) AS t(issue_id text, version_id int)
      ON CONFLICT (jira_issue_id, jira_version_id) DO UPDATE SET is_current = true, last_seen_at = EXCLUDED.last_seen_at, left_seen_at = NULL`;
  }
  await tx.$executeRaw`
    UPDATE jira_issue_versions v SET is_current = false, left_seen_at = ${now}
    WHERE v.is_current
      AND v.jira_issue_id IN (SELECT i::bigint FROM jsonb_array_elements_text(${JSON.stringify(p.issueIds)}::jsonb) AS i)
      AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(${JSON.stringify(p.versionPairs)}::jsonb) AS d(issue_id text, version_id int)
                      WHERE d.issue_id::bigint = v.jira_issue_id AND d.version_id = v.jira_version_id)`;
  return counts;
}

/** The versions of one project, in full (project id and start date included). Call inside a transaction. */
export async function writeProjectVersions(tx: Tx, projectKey: string, versions: ProjectVersionMeta[], now: Date): Promise<number> {
  if (versions.length === 0) return 0;
  const rows = versions.map((v) => ({ id: v.id, project_id: v.projectId, project_key: projectKey, name: v.name, released: v.released, archived: v.archived, start_date: v.startDate, release_date: v.releaseDate }));
  return tx.$executeRaw`
    INSERT INTO jira_versions (jira_version_id, jira_project_id, project_key, name, released, archived, start_date, release_date, first_seen_at, last_seen_at)
    SELECT t.id, t.project_id, t.project_key, t.name, t.released, t.archived, t.start_date::date, t.release_date::date, ${now}, ${now}
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS t(id int, project_id int, project_key text, name text, released boolean, archived boolean, start_date text, release_date text)
    ON CONFLICT (jira_version_id) DO UPDATE SET jira_project_id = EXCLUDED.jira_project_id, project_key = EXCLUDED.project_key, name = EXCLUDED.name,
      released = EXCLUDED.released, archived = EXCLUDED.archived, start_date = EXCLUDED.start_date, release_date = EXCLUDED.release_date, last_seen_at = EXCLUDED.last_seen_at`;
}

// ---------- the capture used by the sync ----------

export type MetadataCapture = {
  /** Store one page of issues. Never throws. */
  capturePage(issues: LiveJiraIssue[], now: Date): Promise<void>;
  /** Fetch the versions of the projects seen (bounded), work through the retry list (bounded), and return what happened. Never throws. */
  finish(now: Date): Promise<MetadataStats>;
};

export function createMetadataCapture(creds: JiraCreds): MetadataCapture {
  const stats = emptyMetadataStats();
  const projectsWithVersions = new Set<string>();
  const failedKeys = new Set<string>();

  async function store(issues: LiveJiraIssue[], now: Date): Promise<boolean> {
    const payload = buildPagePayload(issues);
    stats.issuesSeen += issues.length;
    stats.issuesWithoutId += payload.withoutId;
    try {
      const counts = await syncDb().$transaction((tx) => writePagePayload(tx, payload, now), { timeout: 60_000 });
      stats.pagesCaptured += 1;
      stats.sprintsUpserted += counts.sprints;
      stats.sprintLinksUpserted += counts.sprintLinks;
      stats.versionsFromIssues += counts.versions;
      stats.versionLinksUpserted += counts.versionLinks;
      for (const v of payload.versions) if (v.project_key && PROJECT_KEY.test(v.project_key)) projectsWithVersions.add(v.project_key);
      return true;
    } catch (error) {
      // The transaction rolled back: nothing of this page was stored. The sync carries on; the keys are retried next run.
      console.warn(`[jira-metadata] capturing a page of ${issues.length} issues failed and was rolled back:`, error);
      stats.pagesFailed += 1;
      for (const i of issues) {
        if (!i.jiraIssueId || failedKeys.has(i.key)) continue;
        // bounded in memory as well as in the setting: past the ceiling a key is counted, not kept
        if (failedKeys.size >= MAX_PENDING_KEYS) stats.keysDropped += 1;
        else failedKeys.add(i.key);
      }
      return false;
    }
  }

  return {
    async capturePage(issues, now) {
      await store(issues, now);
    },

    async finish(now) {
      // 1. versions: the projects carried over from earlier runs first, then this run's; at most MAX_VERSION_PROJECTS_PER_RUN requests
      let carriedOver: string[] = [];
      try {
        carriedOver = readPendingProjects(await getSetting<unknown>(PENDING_VERSION_PROJECTS_SETTING));
      } catch (error) {
        console.warn("[jira-metadata] the version retry list could not be read:", error);
      }
      const ordered = [...new Set([...carriedOver, ...[...projectsWithVersions].sort()])];
      const attempt = ordered.slice(0, MAX_VERSION_PROJECTS_PER_RUN);
      const notAttempted = ordered.slice(MAX_VERSION_PROJECTS_PER_RUN);
      const stillOwed = new Set<string>(notAttempted);
      for (const project of attempt) {
        const t0 = Date.now();
        stats.versionProjectRequests += 1;
        try {
          const res = await jiraFetch(creds, `/rest/api/3/project/${encodeURIComponent(project)}/versions`);
          if (!res.ok) {
            if (res.status === 429) stats.versionRateLimited += 1;
            throw new Error(`HTTP ${res.status}`);
          }
          const versions = parseProjectVersions(await res.json());
          await syncDb().$transaction((tx) => writeProjectVersions(tx, project, versions, now));
          stats.versionsUpserted += versions.length;
        } catch (error) {
          console.warn(`[jira-metadata] versions of project ${project} could not be read or stored:`, error);
          stats.versionProjectsFailed += 1;
          stillOwed.add(project);
        }
        stats.versionRequestMs += Date.now() - t0;
      }
      stats.versionProjectsSkipped = notAttempted.length;
      stats.versionProjectsCarried = Math.min(stillOwed.size, MAX_PENDING_VERSION_PROJECTS);
      stats.versionCoveragePartial = stillOwed.size > 0;
      if (stats.versionCoveragePartial) {
        console.warn(`[jira-metadata] version coverage is PARTIAL this run: ${stats.versionProjectsSkipped} project(s) over the ${MAX_VERSION_PROJECTS_PER_RUN}-request ceiling and ${stats.versionProjectsFailed} failed (${stats.versionRateLimited} rate-limited); ${stats.versionProjectsCarried} carried to the next run.`);
      }
      try {
        const owed = [...stillOwed].slice(0, MAX_PENDING_VERSION_PROJECTS);
        if (owed.length > 0 || carriedOver.length > 0) await setSetting(PENDING_VERSION_PROJECTS_SETTING, owed);
      } catch (error) {
        console.warn("[jira-metadata] the version retry list could not be saved:", error);
      }

      // 2. the retry queue: keys from earlier failed pages, then this run's. Bounded, durable, and cleared only for issues actually stored.
      try {
        const queue = new Map<string, PendingKey>(readPendingKeys(await getSetting<unknown>(PENDING_KEYS_SETTING)).map((e) => [e.k, e]));
        const hadStored = queue.size > 0;
        const thisRun = new Set(failedKeys);
        for (const k of failedKeys) if (!queue.has(k)) queue.set(k, { k, a: 0 });
        // keys that failed in this very run were just attempted; leave them for the next run instead of retrying at once
        const retryNow = [...queue.values()].filter((e) => !thisRun.has(e.k)).slice(0, MAX_RETRY_PAGES_PER_RUN * RETRY_PAGE_SIZE);
        for (let at = 0; at < retryNow.length; at += RETRY_PAGE_SIZE) {
          const batch = retryNow.slice(at, at + RETRY_PAGE_SIZE);
          stats.retryRequests += 1;
          let page: { issues: LiveJiraIssue[] };
          try {
            page = await fetchRawJqlPage(creds, `key in (${batch.map((e) => `"${e.k}"`).join(",")})`, { maxResults: RETRY_PAGE_SIZE, pageToken: null, extraFields: [...EXTRA_FIELDS] });
          } catch (error) {
            console.warn("[jira-metadata] retry of earlier failed pages could not be fetched:", error);
            break; // keys and their attempt counts stay as they were
          }
          const stored = await store(page.issues, now);
          if (!stored) continue; // the database refused it: nothing recovered, nothing cleared, no attempt used up
          const returned = new Set(page.issues.filter((i) => i.jiraIssueId).map((i) => i.key)); // only an issue that was actually stored counts as recovered
          for (const e of batch) {
            if (returned.has(e.k)) {
              queue.delete(e.k);
              stats.retriedIssues += 1;
            } else if (e.a + 1 >= MAX_RETRY_ATTEMPTS) {
              queue.delete(e.k);
              stats.retryAbandoned += 1;
              console.warn(`[jira-metadata] giving up on ${e.k}: Jira did not return it in ${MAX_RETRY_ATTEMPTS} attempts (deleted or not visible?).`);
            } else {
              queue.set(e.k, { k: e.k, a: e.a + 1 });
            }
          }
        }
        const all = [...queue.values()];
        const remaining = all.slice(0, MAX_PENDING_KEYS);
        stats.keysDropped += all.length - remaining.length;
        stats.pendingKeys = remaining.length;
        if (stats.keysDropped > 0) console.warn(`[jira-metadata] ${stats.keysDropped} failed issue key(s) did not fit in the ${MAX_PENDING_KEYS}-key retry queue; their metadata stays uncaptured until the issues change again.`);
        if (remaining.length > 0 || hadStored) await setSetting(PENDING_KEYS_SETTING, remaining);
      } catch (error) {
        console.warn("[jira-metadata] the retry list could not be read or saved:", error);
      }
      return { ...stats };
    },
  };
}
