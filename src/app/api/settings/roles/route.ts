import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth";
import { roleActorFor } from "@/lib/roles/delegation";
import { createRole } from "@/lib/roles/store";
import { buildRolesPayload } from "@/lib/roles/payload";
import { failure, json } from "@/lib/roles/http";

export const dynamic = "force-dynamic";

// Roles and which pages each can open. Administrators, and roles given Roles & Access (manage_roles; see delegation.ts for the guardrails); every write is audited by the store. A role changes WHICH PAGES a person may open,
// never what they may see or change: capability and visibility checks still run on every page and API route.

export async function GET() {
  const actor = await requirePermission("manage_roles");
  if (!actor) return json({ message: "Forbidden." }, 403);
  try {
    return json({ ...(await buildRolesPayload()) });
  } catch (e) {
    return failure(e, "load the roles");
  }
}

/** body: { label, baseRole, copyFrom? } */
export async function POST(req: NextRequest) {
  const actor = await requirePermission("manage_roles");
  if (!actor) return json({ message: "Forbidden." }, 403);
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ message: "Invalid request." }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((k) => k !== "label" && k !== "baseRole" && k !== "copyFrom")) return json({ message: "Unknown field in the request." }, 422);
  try {
    const role = await createRole(await roleActorFor(actor), { label: body.label, baseRole: body.baseRole, copyFrom: body.copyFrom });
    return json({ role: { key: role.key, label: role.label, baseRole: role.baseRole, builtin: role.builtin, pages: role.pages } }, 201);
  } catch (e) {
    return failure(e, "create the role");
  }
}
