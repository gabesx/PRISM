import { json, prismGate } from "@/lib/prism/gate";
import { countOpenForViews } from "@/lib/prism/pulls/list";

// The open counts beside my entries in the sidebar. `reviewRequests` is null while I have no linked GitHub account. Needs prism_access.
export async function GET() {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  return json({ ...(await countOpenForViews(gate.user)) });
}
