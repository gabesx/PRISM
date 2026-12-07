import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth";
import { roleActorFor } from "@/lib/roles/delegation";
import { deleteRole, updateRole } from "@/lib/roles/store";
import { failure, json } from "@/lib/roles/http";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ key: string }> };

/** body: { label?, baseRole?, pages? } (pages: { <page id>: true | false }). A built-in role accepts only pages; Admin accepts nothing. */
export async function PATCH(req: NextRequest, { params }: Params) {
  const actor = await requirePermission("manage_roles");
  if (!actor) return json({ message: "Forbidden." }, 403);
  const { key } = await params;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ message: "Invalid request." }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((k) => k !== "label" && k !== "baseRole" && k !== "pages")) return json({ message: "Unknown field in the request." }, 422);
  try {
    const role = await updateRole(await roleActorFor(actor), key, { label: body.label, baseRole: body.baseRole, pages: body.pages });
    return json({ role: { key: role.key, label: role.label, baseRole: role.baseRole, builtin: role.builtin, pages: role.pages } });
  } catch (e) {
    return failure(e, "update the role");
  }
}

/** A custom role with no accounts. Built-in roles and roles in use are refused. */
export async function DELETE(_req: NextRequest, { params }: Params) {
  const actor = await requirePermission("manage_roles");
  if (!actor) return json({ message: "Forbidden." }, 403);
  const { key } = await params;
  try {
    await deleteRole(await roleActorFor(actor), key);
    return json({});
  } catch (e) {
    return failure(e, "delete the role");
  }
}
