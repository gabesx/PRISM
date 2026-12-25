import { NextRequest } from "next/server";
import { hitRateLimit } from "@/lib/rateLimit";
import { json, prismGate } from "@/lib/prism/gate";
import { failureResponse, repoParam } from "@/lib/prism/docs/http";
import { cleanSearchTerm } from "@/lib/prism/docs/github";
import { readOrgSearch, readSearch, withDocs } from "@/lib/prism/docs/service";

// Full-text search of Markdown documents (default branches: that is what GitHub indexes), in one repository or, with scope=all, in every repository of the
// organisation on the caller's own list. With their own token, so it can only find what they can already read. Rate limited per person: GitHub's code search allows about ten requests a minute, so more would only be refused there.

export async function GET(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const everywhere = req.nextUrl.searchParams.get("scope") === "all";
  const repo = repoParam(req.nextUrl.searchParams.get("repositoryId"));
  const term = cleanSearchTerm(req.nextUrl.searchParams.get("q"));
  if (!repo && !everywhere) return json({ message: "Not found." }, 404);
  if (!term) return json({ message: "Type at least two letters." }, 400);
  const limited = await hitRateLimit(`prism-docs-search:${gate.user.id}`, 10, 60);
  if (!limited.allowed) return json({ message: "Too many searches. Try again in a minute." }, 429);
  if (everywhere || !repo) {
    const all = await withDocs(gate.user.id, "read", (c) => readOrgSearch(c, term));
    return all.ok ? json({ hits: all.value }) : failureResponse(all.failure);
  }
  const r = await withDocs(gate.user.id, "read", (c) => readSearch(c, repo, term));
  if (!r.ok) return failureResponse(r.failure);
  return json({ hits: r.value.hits.map((h) => ({ ...h, repositoryId: repo })), defaultBranch: r.value.repository.defaultBranch });
}
