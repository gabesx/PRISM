import { json, prismGate } from "@/lib/prism/gate";
import { listNotifications } from "@/lib/prism/pulls/notifications";

// The bell: my latest notifications and how many are unread. Only mine, and only for pull requests I can still open. Needs prism_access.
export async function GET() {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  return json({ ...(await listNotifications(gate.user)) });
}
