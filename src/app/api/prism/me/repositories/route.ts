import { json, prismGate } from "@/lib/prism/gate";
import { readableRepositories } from "@/lib/prism/scope";

// The repositories the signed-in person may open: their active grants on onboarded repositories of an active installation. Needs prism_access;
// prism_manage does not substitute for it, and without a grant the list is simply empty.

export async function GET() {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  return json({ repositories: await readableRepositories(gate.user.id) });
}
