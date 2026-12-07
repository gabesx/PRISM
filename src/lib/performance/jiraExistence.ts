import { jiraFetch, type JiraCreds } from "./jira";

// Asking Jira whether specific issues exist. Everything here returns a TAGGED OUTCOME instead of throwing, so the caller can tell
// "Jira says it is gone" apart from "Jira could not tell us" (timeout, rate limit, 5xx, 401/403, no Browse permission).
//
// Why this is not just "404 means deleted": Jira Cloud answers 404 both for an issue that does not exist AND for one the calling
// account may not see. So a 404 only counts as "missing" after the account is shown to have Browse permission on that project
// (see `canBrowse`); otherwise it is unverifiable.

export type SearchOutcome =
  | { kind: "ok"; found: Set<string> }
  /** JQL rejected specific keys as nonexistent; the rest of the batch can be re-asked */
  | { kind: "unknown_keys"; keys: string[] }
  /** JQL 400 we could not attribute to specific keys: fall back to asking per issue */
  | { kind: "bad_request" }
  /** 401/403: credentials or permissions problem — nothing can be concluded */
  | { kind: "denied"; status: number }
  | { kind: "error"; reason: string };

export type IssueOutcome =
  | { kind: "exists"; actualKey: string }
  | { kind: "not_found" }
  | { kind: "denied"; status: number }
  | { kind: "error"; reason: string };

export interface JiraProbe {
  /** Which of `keys` does a JQL search return? Only issues the account can see are returned. */
  search(keys: string[]): Promise<SearchOutcome>;
  getIssue(key: string): Promise<IssueOutcome>;
  /** true/false = Jira answered; null = could not tell */
  canBrowse(projectKey: string): Promise<boolean | null>;
}

const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const KEY_IN_MESSAGE = /'([A-Za-z][A-Za-z0-9_]*-\d+)'/g;

async function attempt<T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; reason: string }> {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    return { ok: false, reason: `request failed: ${String(error).slice(0, 160)}` };
  }
}

export function createJiraProbe(creds: JiraCreds): JiraProbe {
  return {
    async search(keys) {
      if (keys.some((k) => !ISSUE_KEY.test(k))) return { kind: "bad_request" };
      const jql = `issuekey in (${keys.map((k) => `"${k}"`).join(",")})`;
      const found = new Set<string>();
      let nextPageToken: string | null = null;
      for (let page = 0; page < 5; page++) {
        const r = await attempt(() =>
          jiraFetch(creds, "/rest/api/3/search/jql", {
            method: "POST",
            body: JSON.stringify({ jql, fields: ["summary"], maxResults: Math.min(100, keys.length), ...(nextPageToken ? { nextPageToken } : {}) }),
          })
        );
        if (!r.ok) return { kind: "error", reason: r.reason };
        const res = r.value;
        if (res.status === 401 || res.status === 403) return { kind: "denied", status: res.status };
        if (res.status === 400) {
          const body = (await attempt(() => res.json())) as { ok: true; value: { errorMessages?: string[] } } | { ok: false };
          const messages = body.ok ? body.value.errorMessages ?? [] : [];
          const wanted = new Set(keys.map((k) => k.toUpperCase()));
          const unknown = messages.flatMap((m) => [...m.matchAll(KEY_IN_MESSAGE)].map((x) => x[1].toUpperCase())).filter((k) => wanted.has(k));
          return unknown.length > 0 ? { kind: "unknown_keys", keys: [...new Set(unknown)] } : { kind: "bad_request" };
        }
        if (!res.ok) return { kind: "error", reason: `HTTP ${res.status}` };
        const data = await attempt(() => res.json());
        if (!data.ok) return { kind: "error", reason: data.reason };
        const body = data.value as { issues?: { key?: string }[]; nextPageToken?: string | null };
        for (const i of body.issues ?? []) if (typeof i.key === "string") found.add(i.key);
        nextPageToken = body.nextPageToken ?? null;
        if (!nextPageToken || (body.issues ?? []).length === 0) return { kind: "ok", found };
      }
      return { kind: "error", reason: "search paging did not finish" };
    },

    async getIssue(key) {
      if (!ISSUE_KEY.test(key)) return { kind: "error", reason: "malformed key" };
      const r = await attempt(() => jiraFetch(creds, `/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary`));
      if (!r.ok) return { kind: "error", reason: r.reason };
      const res = r.value;
      if (res.status === 404) return { kind: "not_found" };
      if (res.status === 401 || res.status === 403) return { kind: "denied", status: res.status };
      if (!res.ok) return { kind: "error", reason: `HTTP ${res.status}` };
      const data = await attempt(() => res.json());
      // A moved issue answers under its new key: it still exists.
      return data.ok ? { kind: "exists", actualKey: String((data.value as { key?: string }).key ?? key) } : { kind: "error", reason: data.reason };
    },

    async canBrowse(projectKey) {
      const r = await attempt(() => jiraFetch(creds, `/rest/api/3/mypermissions?projectKey=${encodeURIComponent(projectKey)}&permissions=BROWSE_PROJECTS`));
      if (!r.ok || !r.value.ok) return null;
      const data = await attempt(() => r.value.json());
      if (!data.ok) return null;
      const have = (data.value as { permissions?: { BROWSE_PROJECTS?: { havePermission?: boolean } } }).permissions?.BROWSE_PROJECTS?.havePermission;
      return typeof have === "boolean" ? have : null;
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------- verdicts

/** `moved`: Jira answers this key with an issue that now has a DIFFERENT key (it was moved to another project); `to` is that key. */
export type Verdict = { kind: "exists" } | { kind: "moved"; to: string } | { kind: "missing" } | { kind: "unverifiable"; reason: string };

export type ClassifyResult = {
  verdicts: Map<string, Verdict>;
  /** set when Jira refused us (401/403): the run must stop, and nothing in this batch is concluded */
  aborted: string | null;
};

const projectOf = (key: string) => key.split("-")[0];

/**
 * Decide, for each key, whether Jira says the issue exists, is missing, or cannot be judged.
 * "missing" requires ALL of: absent from the batch search, a 404 on the direct lookup, and Browse permission on its project.
 */
export async function classifyKeys(keys: string[], probe: JiraProbe): Promise<ClassifyResult> {
  const verdicts = new Map<string, Verdict>();
  let aborted: string | null = null;
  const unverifiable = (k: string, reason: string) => verdicts.set(k, { kind: "unverifiable", reason });
  const candidates: string[] = [];

  // 1. one batch search; the issues it returns exist.
  let toSearch = [...keys];
  for (let round = 0; round < 4 && toSearch.length > 0; round++) {
    const r = await probe.search(toSearch);
    if (r.kind === "ok") {
      for (const k of toSearch) {
        if (r.found.has(k)) verdicts.set(k, { kind: "exists" });
        else candidates.push(k);
      }
      toSearch = [];
    } else if (r.kind === "unknown_keys") {
      candidates.push(...r.keys);
      toSearch = toSearch.filter((k) => !r.keys.includes(k.toUpperCase()));
    } else if (r.kind === "bad_request") {
      candidates.push(...toSearch);
      toSearch = [];
    } else if (r.kind === "denied") {
      aborted = `Jira answered ${r.status} to the existence search`;
      for (const k of keys) if (!verdicts.has(k)) unverifiable(k, aborted);
      return { verdicts, aborted };
    } else {
      for (const k of toSearch) unverifiable(k, `search failed: ${r.reason}`);
      toSearch = [];
    }
  }
  for (const k of toSearch) unverifiable(k, "search did not settle"); // gave up after repeated 400s

  // 2. everything the search did not return is confirmed one by one.
  const canBrowse = new Map<string, boolean | null>();
  for (const k of candidates) {
    if (aborted) {
      unverifiable(k, aborted);
      continue;
    }
    const r = await probe.getIssue(k);
    // A moved issue answers under its NEW key: that is positive evidence it was moved, not that it is still here under this key.
    if (r.kind === "exists") {
      const actual = r.actualKey.trim().toUpperCase();
      verdicts.set(k, actual && actual !== k.toUpperCase() && ISSUE_KEY.test(actual) ? { kind: "moved", to: actual } : { kind: "exists" });
    }
    else if (r.kind === "denied") {
      aborted = `Jira answered ${r.status} to an issue lookup`;
      unverifiable(k, aborted);
    } else if (r.kind === "error") unverifiable(k, r.reason);
    else {
      // 404: gone, OR hidden from this account. Only trust it where the account is shown to be able to browse the project.
      const project = projectOf(k);
      if (!canBrowse.has(project)) canBrowse.set(project, await probe.canBrowse(project));
      const browse = canBrowse.get(project);
      if (browse === true) verdicts.set(k, { kind: "missing" });
      else unverifiable(k, browse === false ? `no Browse permission on project ${project}` : `could not verify Browse permission on ${project}`);
    }
  }
  return { verdicts, aborted };
}
