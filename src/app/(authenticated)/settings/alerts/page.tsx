import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewAlerts } from "@/lib/nav";
import AlertSettingsForm from "@/components/AlertSettingsForm";

export const dynamic = "force-dynamic";

export default async function AlertSettingsPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!hasPermission(user, "access_performance") || !canViewAlerts(user.role)) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="text-sm text-slate-500 mt-2">KPI alert settings are available to administrators and managers.</p>
      </div>
    );
  }
  return <AlertSettingsForm />;
}
