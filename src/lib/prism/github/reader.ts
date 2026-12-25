import type { GithubClient, GraphqlError } from "@/lib/prism/github/httpClient";
import { SYNC_REQUEST_BUDGET } from "../constants";
import { client, guard, type ClientDeps } from "./client";
import { PrismGithubError } from "./errors";

// The one door through which Phase B reads pull request data from GitHub, with an installation token. Two capabilities only:
//   * graphql(): QUERIES. The text is checked first and anything that is not a plain query (a mutation, a subscription) is refused before any
//     request is made, so a coding mistake cannot turn a read into a write. (The real barrier is that the installation holds read permissions only.)
//   * rest(): GET requests for paths built from validated owner/name and numeric ids.
// One reader = one budget: it counts every HTTP request (retries included) and stops with a rate-limited error when the budget is spent.

/** Remove comments and string literals so a keyword inside either cannot hide or fake an operation, then insist on a query operation only. */
export function assertQueryOnly(query: string): void {
  const stripped = query
    .replace(/"""[\s\S]*?"""/g, " ")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/#[^\n]*/g, " ");
  if (/\b(mutation|subscription)\b/i.test(stripped)) throw new PrismGithubError("rejected", null);
  // Must start with `query ...` or a bare selection set, and every operation keyword that appears must be `query`.
  if (!/^\s*(query\b|\{|fragment\b)/i.test(stripped)) throw new PrismGithubError("rejected", null);
  if (/\bquery\b/i.test(stripped) === false && !/^\s*\{/.test(stripped)) throw new PrismGithubError("rejected", null);
}

export type ReaderDeps = ClientDeps & { requestLimit?: number; /** Called when GitHub refuses the token (401), so a cached copy is not used again. */ onUnauthorized?: () => void };

export class PrismReader {
  private readonly c: GithubClient;
  private readonly onUnauthorized?: () => void;
  constructor(token: string, deps: ReaderDeps = {}) {
    this.onUnauthorized = deps.onUnauthorized;
    this.c = client(token, deps, deps.requestLimit ?? SYNC_REQUEST_BUDGET);
  }
  /** HTTP requests made so far (retries included). */
  get requests(): number {
    return this.c.requests;
  }
  private async run<T>(request: () => Promise<T>): Promise<T> {
    try {
      return await guard(request);
    } catch (e) {
      if (e instanceof PrismGithubError && e.kind === "unauthorized") this.onUnauthorized?.();
      throw e;
    }
  }
  /** `errors` receives what GitHub reported next to the data (see GithubClient.graphql). */
  async graphql<T>(query: string, variables: Record<string, unknown>, errors?: GraphqlError[]): Promise<T> {
    assertQueryOnly(query);
    return this.run(() => this.c.graphql<T>(query, variables, errors));
  }
  async rest<T>(path: string): Promise<T> {
    if (!path.startsWith("/repos/")) throw new PrismGithubError("rejected", null);
    return (await this.run(() => this.c.rest<T>(path))).json;
  }
}
