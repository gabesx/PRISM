// Test-only helper (not imported by application code): a fake GitHub that answers exactly the requests PRISM's Phase B reader makes, from
// in-memory state, and records what it was asked. Shapes follow GitHub's documentation, so tests built on it are NOT evidence that the real API
// behaves this way (see docs/prism/phase-b.md, "Unverified without a real installation").
import { PHASE_B_TOKEN_PERMISSIONS } from "../constants";
import type { GqlPullRequest, RestComment, RestCommit, RestFile } from "../github/pulls";

/**
 * The date every fixture is anchored to. A test whose result depends on the engine's own clock (a "last N days" window) must run the
 * engine on THIS date (`deps({ now: () => FIXTURE_BASE })`), not on the real one: against the real clock such a test passes until the
 * calendar moves past the window, then fails with no code change (that is how the 180-day backfill test broke on 2026-11-09).
 */
export const FIXTURE_BASE = Date.parse("2026-11-08T00:00:00Z");
export const iso = (days: number, base = FIXTURE_BASE) => new Date(base + days * 86_400_000).toISOString();

export function pr(n: number, over: Partial<GqlPullRequest> = {}): GqlPullRequest {
  return {
    id: `PR_${n}`, databaseId: 1000 + n, number: n, title: `PR ${n}`, state: "OPEN", isDraft: false, url: `https://github.com/allofresh/repo/pull/${n}`, body: `Body ${n}`,
    author: { login: "Alice", __typename: "User", databaseId: 11 },
    baseRefName: "main", headRefName: `feature-${n}`, headRefOid: `${String(n).padStart(2, "0")}`.repeat(20), headRepository: { nameWithOwner: "allofresh/repo" },
    additions: 5, deletions: 2, changedFiles: 1, createdAt: iso(-10), updatedAt: iso(-1), closedAt: null, mergedAt: null, mergedBy: null,
    reviewDecision: null, milestone: null, labels: { nodes: [] }, assignees: { nodes: [] }, reviewRequests: { nodes: [] },
    comments: { totalCount: 0 }, commits: { totalCount: 1 }, reviews: { totalCount: 0, nodes: [] },
    headCommit: { nodes: [{ commit: { oid: `${String(n).padStart(2, "0")}`.repeat(20), statusCheckRollup: { state: "SUCCESS", contexts: { totalCount: 1, nodes: [{ __typename: "CheckRun", databaseId: 5000 + n, name: "ci", status: "COMPLETED", conclusion: "SUCCESS", startedAt: iso(-1), completedAt: iso(-1), detailsUrl: "https://ci.example/1" }] } } } }] },
    ...over,
  };
}

export class FakeGithub {
  prs = new Map<string, GqlPullRequest[]>(); // full name -> nodes
  issueComments = new Map<string, RestComment[]>(); // `${full}#${n}`
  reviewComments = new Map<string, RestComment[]>();
  commits = new Map<string, RestCommit[]>(); // `${full}#${n}`
  files = new Map<string, RestFile[]>(); // `${full}#${n}`
  tokenRequests: { installation: string; permissions: unknown }[] = [];
  graphqlCalls: { query: string; variables: Record<string, unknown> }[] = [];
  restPaths: string[] = [];
  /** When set, every API call (except token minting) answers with this status. */
  failWith: { status: number; headers?: Record<string, string> } | null = null;
  tokenStatus = 201;
  /** When set, reading one pull request answers 200 with a null pull request and an error of this type (GitHub could not load it this time). */
  partialError: string | null = null;

  add(full: string, ...nodes: GqlPullRequest[]) {
    this.prs.set(full, [...(this.prs.get(full) ?? []), ...nodes]);
  }
  replace(full: string, node: GqlPullRequest) {
    this.prs.set(full, (this.prs.get(full) ?? []).map((n) => (n.number === node.number ? node : n)));
  }
  remove(full: string, number: number) {
    this.prs.set(full, (this.prs.get(full) ?? []).filter((n) => n.number !== number));
  }

  fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const u = new URL(url);
    if (u.host !== "api.github.com") throw new Error(`unexpected host ${u.host}`);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const tok = u.pathname.match(/^\/app\/installations\/(\d+)\/access_tokens$/);
    if (tok) {
      this.tokenRequests.push({ installation: tok[1], permissions: JSON.parse(String(init?.body ?? "{}")).permissions });
      return this.tokenStatus === 201 ? json({ token: "tok-B", expires_at: "2099-01-01T00:00:00Z" }, 201) : new Response("{}", { status: this.tokenStatus });
    }
    if (this.failWith) return new Response("{}", { status: this.failWith.status, headers: this.failWith.headers });
    if (u.pathname === "/graphql") {
      const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
      this.graphqlCalls.push({ query, variables });
      const full = `${variables.owner}/${variables.name}`;
      const all = this.prs.get(full);
      if (!all) return json({ data: { repository: null } });
      if (query.includes("PrismPullRequests")) {
        const states = (variables.states as string[]) ?? [];
        const sorted = all.filter((n) => states.includes(String(n.state))).sort((a, b) => Date.parse(String(b.updatedAt)) - Date.parse(String(a.updatedAt)));
        const first = Number(variables.first);
        const start = variables.after ? Number(variables.after) : 0;
        const nodes = sorted.slice(start, start + first);
        const hasNextPage = start + first < sorted.length;
        return json({ data: { repository: { pullRequests: { pageInfo: { hasNextPage, endCursor: hasNextPage ? String(start + first) : null }, nodes } } } });
      }
      if (query.includes("PrismPullRequest")) {
        const found = all.find((n) => n.number === variables.number);
        if (this.partialError) return json({ data: { repository: { pullRequest: null } }, errors: [{ type: this.partialError, path: ["repository", "pullRequest"], message: "Something went wrong" }] });
        return found ? json({ data: { repository: { pullRequest: found } } }) : json({ data: { repository: { pullRequest: null } }, errors: [{ type: "NOT_FOUND", path: ["repository", "pullRequest"], message: "Could not resolve to a PullRequest" }] });
      }
      return json({ errors: [{ message: "unknown query" }] }, 400);
    }
    const cm = u.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)\/commits$/);
    if (cm) {
      this.restPaths.push(u.pathname + u.search);
      const list = this.commits.get(`${cm[1]}/${cm[2]}#${cm[3]}`) ?? [];
      const page = Number(u.searchParams.get("page") ?? 1);
      return json(list.slice((page - 1) * 100, page * 100));
    }
    const fm = u.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)\/files$/);
    if (fm) {
      this.restPaths.push(u.pathname + u.search);
      const list = this.files.get(`${fm[1]}/${fm[2]}#${fm[3]}`) ?? [];
      const page = Number(u.searchParams.get("page") ?? 1);
      return json(list.slice((page - 1) * 100, page * 100));
    }
    const c = u.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/(issues|pulls)\/(\d+)\/comments$/);
    if (c) {
      this.restPaths.push(u.pathname + u.search);
      const store = c[3] === "issues" ? this.issueComments : this.reviewComments;
      const list = store.get(`${c[1]}/${c[2]}#${c[4]}`) ?? [];
      const page = Number(u.searchParams.get("page") ?? 1);
      return json(list.slice((page - 1) * 100, page * 100));
    }
    return new Response("{}", { status: 404 });
  };
}

/** The permissions the fake installation holds when Phase B has been approved. */
export const PHASE_B_PERMISSIONS_JSON = JSON.stringify({ ...PHASE_B_TOKEN_PERMISSIONS });
