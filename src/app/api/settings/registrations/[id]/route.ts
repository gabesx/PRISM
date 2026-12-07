import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth";
import { approveRegistration, rejectRegistration, RegistrationError, resetRegistration } from "@/lib/registration";
import { json } from "@/lib/roles/http";

export const dynamic = "force-dynamic";

/**
 * Decide one registration request: { action: "approve", role } | { action: "reject", reason? } | { action: "reset" }.
 * manage_users is required here; the role the approver may assign, self-approval and double decisions are enforced in lib/registration.ts.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const actor = await requirePermission("manage_users");
  if (!actor) return json({ message: "Forbidden." }, 403);
  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id) || id < 1) return json({ message: "Request not found." }, 404);
  const body = (await req.json().catch(() => null)) as { action?: unknown; role?: unknown; reason?: unknown } | null;
  if (!body || typeof body.action !== "string") return json({ message: "Invalid request." }, 422);
  try {
    if (body.action === "approve") await approveRegistration(actor, id, typeof body.role === "string" ? body.role : "");
    else if (body.action === "reject") await rejectRegistration(actor, id, typeof body.reason === "string" ? body.reason : null);
    else if (body.action === "reset") await resetRegistration(actor, id);
    else return json({ message: "Unknown action." }, 422);
    return json({});
  } catch (error) {
    if (error instanceof RegistrationError) return json({ message: error.message }, error.status);
    console.error("[registration] decision failed:", error instanceof Error ? error.message : "unknown error");
    return json({ message: "Could not save the decision." }, 500);
  }
}
