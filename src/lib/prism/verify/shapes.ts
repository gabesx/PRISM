import { fetchIssueComments, fetchPullRequestCommits, fetchPullRequestFiles, fetchPullRequestPage, fetchReviewComments } from "../github/pulls";
import type { PrismReader } from "../github/reader";
import { mapComment, mapPullRequest } from "../sync/mapper";
import { errorCode } from "../github/errors";

// A read-only check of the assumptions PRISM makes about GitHub's real API, to be run by the owner against a DISPOSABLE test repository with a
// separate test App (see docs/prism/github-integration-test.md). It uses the same guarded reader and mappers as the product. It reports COUNTS and
// error codes only: never a title, a body, a comment, a file name or a diff, so its output can be pasted into a report.

export type ShapeCheck = { id: string; label: string; status: "PASS" | "FAIL" | "INFO"; detail: string };

const SAMPLE = 5; // pull requests examined in depth

async function attempt<T>(id: string, label: string, out: ShapeCheck[], f: () => Promise<{ ok: boolean; detail: string; value?: T }>): Promise<T | undefined> {
  try {
    const r = await f();
    out.push({ id, label, status: r.ok ? "PASS" : "FAIL", detail: r.detail });
    return r.value;
  } catch (e) {
    out.push({ id, label, status: "FAIL", detail: `request failed: ${errorCode(e)}` });
    return undefined;
  }
}

export async function verifyGithubShapes(reader: PrismReader, fullName: string): Promise<ShapeCheck[]> {
  const out: ShapeCheck[] = [];
  const page = await attempt("graphql-list", "GraphQL pull request list query is accepted (token with the four read permissions only)", out, async () => {
    const p = await fetchPullRequestPage(reader, fullName, { states: ["OPEN", "CLOSED", "MERGED"], first: 25 });
    const unmappable = p.nodes.filter((n) => mapPullRequest(n) === null).length;
    return { ok: unmappable === 0, detail: `${p.nodes.length} pull requests on the first page, ${unmappable} that the mapper rejects, more pages: ${p.hasNextPage}`, value: p };
  });
  if (!page) return out;
  const withRollup = page.nodes.filter((n) => (n.headCommit?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes?.length ?? 0) > 0).length;
  out.push({ id: "rollup", label: "statusCheckRollup contexts are returned for the head commit", status: withRollup > 0 ? "PASS" : "INFO", detail: `${withRollup} of ${page.nodes.length} pull requests carry at least one check context${withRollup === 0 ? " (create a pull request with a check or a commit status to verify this)" : ""}` });
  const withReviews = page.nodes.filter((n) => (n.reviews?.nodes?.length ?? 0) > 0).length;
  const withRequests = page.nodes.filter((n) => (n.reviewRequests?.nodes?.length ?? 0) > 0).length;
  out.push({ id: "reviews", label: "reviews and review requests are returned", status: withReviews + withRequests > 0 ? "PASS" : "INFO", detail: `${withReviews} pull requests with reviews, ${withRequests} with requested reviewers` });

  for (const n of page.nodes.slice(0, SAMPLE)) {
    const tag = `#${n.number}`;
    await attempt(`issue-comments${tag}`, `REST issue comments ${tag} (Pull requests: read, no Issues permission)`, out, async () => {
      const r = await fetchIssueComments(reader, fullName, n.number);
      const bad = r.items.filter((c) => mapComment("issue", c) === null).length;
      return { ok: bad === 0, detail: `${r.items.length} comments, ${bad} the mapper rejects` };
    });
    await attempt(`review-comments${tag}`, `REST review comments ${tag}`, out, async () => {
      const r = await fetchReviewComments(reader, fullName, n.number);
      const rows = r.items.map((c) => mapComment("review", c));
      const bad = rows.filter((x) => x === null).length;
      const outdated = rows.filter((x) => x?.outdated).length;
      const noLine = rows.filter((x) => x && x.line === null).length;
      const left = rows.filter((x) => x?.side === "LEFT").length;
      const multi = rows.filter((x) => x && x.startLine !== null).length;
      // PRISM calls a comment outdated when GitHub gives it no `line`, and places a comment only when it has a `line` and a `side`. A line without a side
      // breaks that rule and fails; `position` is reported for information only (real data showed comments with a position but no line).
      const lineNoPosition = r.items.filter((c) => c.line != null && c.position == null).length;
      const positionNoLine = r.items.filter((c) => c.line == null && c.position != null).length;
      const noSide = r.items.filter((c) => c.line != null && c.side !== "LEFT" && c.side !== "RIGHT").length;
      return { ok: bad === 0 && noSide === 0, detail: `${r.items.length} comments, ${bad} rejected; outdated ${outdated}, without line ${noLine}, on the left side ${left}, multi-line ${multi}; line without position ${lineNoPosition}, position without line ${positionNoLine}, line without side ${noSide}` };
    });
    await attempt(`commits${tag}`, `REST commits ${tag}`, out, async () => {
      const r = await fetchPullRequestCommits(reader, fullName, n.number);
      const sound = r.items.filter((c) => typeof c.sha === "string" && /^[0-9a-f]{40,64}$/i.test(c.sha) && typeof c.commit?.message === "string").length;
      return { ok: sound === r.items.length, detail: `${r.items.length} commits, ${sound} with a valid sha and message, complete: ${r.complete}` };
    });
    await attempt(`files${tag}`, `REST changed files ${tag}`, out, async () => {
      const r = await fetchPullRequestFiles(reader, fullName, n.number);
      const named = r.items.filter((f) => typeof f.filename === "string" && f.filename.length > 0).length;
      const noPatch = r.items.filter((f) => !f.patch).length;
      const statuses = [...new Set(r.items.map((f) => String(f.status)))].sort().join(",");
      const renamed = r.items.filter((f) => f.status === "renamed" && typeof f.previous_filename === "string").length;
      return { ok: named === r.items.length, detail: `${r.items.length} files, ${named} named, ${noPatch} without a patch (binary or large), ${renamed} renamed with a previous name; statuses seen: ${statuses || "none"}; complete: ${r.complete}` };
    });
  }
  return out;
}

export const summarizeShapes = (checks: ShapeCheck[]) => ({ pass: checks.filter((c) => c.status === "PASS").length, fail: checks.filter((c) => c.status === "FAIL").length, info: checks.filter((c) => c.status === "INFO").length });
