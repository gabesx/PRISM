import { json, prismGate } from "@/lib/prism/gate";
import { listFacets } from "@/lib/prism/pulls/list";

// Filter options (repositories, authors, labels, assignees) drawn only from the repositories the person has a grant on.

export async function GET() {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  return json({ facets: await listFacets(gate.user) });
}
