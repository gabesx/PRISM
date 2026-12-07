import { getCurrentUser, hasPermission } from "@/lib/auth";
import { buildRolesPayload } from "@/lib/roles/payload";
import RolesAccessManager from "@/components/RolesAccessManager";

export const dynamic = "force-dynamic";

export default async function RolesAccessPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!hasPermission(user, "manage_roles")) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="text-sm text-slate-500 mt-2">
          Managing roles requires the <code>manage_roles</code> permission.
        </p>
      </div>
    );
  }
  return <RolesAccessManager initial={await buildRolesPayload()} />;
}
