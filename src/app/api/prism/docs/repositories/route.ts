import { json, prismGate } from "@/lib/prism/gate";
import { listUserRepositories } from "@/lib/prism/docs/github";
import { failureResponse } from "@/lib/prism/docs/http";
import { withDocs } from "@/lib/prism/docs/service";

// The repositories THIS person can read in the allowed organisation, straight from GitHub with their own token (never cached, never shared
// between people). Repositories outside the organisation are dropped even if GitHub were to return them.

export async function GET() {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const r = await withDocs(gate.user.id, "list", (c) => listUserRepositories(c.token, c.scope.installationId, c.scope.org));
  if (!r.ok) return failureResponse(r.failure);
  return json({ repositories: r.value.repositories, complete: r.value.complete });
}
