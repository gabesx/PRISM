import { NextRequest } from "next/server";
import { hitRateLimit } from "@/lib/rateLimit";
import { json, prismGate } from "@/lib/prism/gate";
import { failureResponse, repoParam } from "@/lib/prism/docs/http";
import { cleanSearchTerm } from "@/lib/prism/docs/github";
import { readSearch, withDocs } from "@/lib/prism/docs/service";

// Full-text search of one repository's Markdown documents (its default branch: that is what GitHub indexes), with the caller's own token, so it can only
// find what they can already read. Rate limited per person: GitHub's code search allows very few requests a minute.

export async function GET(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const repo = repoParam(req.nextUrl.searchParams.get("repositoryId"));
  const term = cleanSearchTerm(req.nextUrl.searchParams.get("q"));
  if (!repo) return json({ message: "Not found." }, 404);
  if (!term) return json({ message: "Type at least two letters." }, 400);
  const limited = await hitRateLimit(`prism-docs-search:${gate.user.id}`, 20, 60);
  if (!limited.allowed) return json({ message: "Too many searches. Try again in a minute." }, 429);
  const r = await withDocs(gate.user.id, "read", (c) => readSearch(c, repo, term));
  if (!r.ok) return failureResponse(r.failure);
  return json({ hits: r.value.hits, defaultBranch: r.value.repository.defaultBranch });
}
