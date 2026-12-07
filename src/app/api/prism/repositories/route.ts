import { json, prismGate } from "@/lib/prism/gate";
import { listRepositories } from "@/lib/prism/repositories";

// Every repository the installation can reach, with its onboarding status: administration view (prism_manage). Listing a repository here is not
// access to its content; Phase A has no content to read, and Phase B reads are limited by grants (scope.ts), never by this list.

export async function GET() {
  const gate = await prismGate("prism_manage", { requireEnabled: false });
  if (!gate.ok) return gate.response;
  return json({ repositories: await listRepositories() });
}
