import { getCurrentUser, hasPermission } from "@/lib/auth";
import { API_AREAS } from "@/lib/apiContract/catalog";
import ApiContractView from "@/components/ApiContractView";

export const dynamic = "force-dynamic";

export default async function ApiContractPage() {
  const user = await getCurrentUser();
  if (!user) return null; // layout already redirects

  if (!hasPermission(user, "manage_settings")) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="text-sm text-slate-500 mt-2">The API contract is for administrators.</p>
      </div>
    );
  }

  return <ApiContractView areas={API_AREAS} />;
}
