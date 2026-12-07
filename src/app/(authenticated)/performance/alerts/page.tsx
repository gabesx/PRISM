import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewAlerts } from "@/lib/nav";
import AlertsView from "@/components/performance/AlertsView";

export const dynamic = "force-dynamic";

export default async function AlertsPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!hasPermission(user, "access_performance") || !canViewAlerts(user.role)) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="mt-2 text-sm text-slate-500">Alerts are available to administrators and managers.</p>
      </div>
    );
  }
  return <AlertsView />;
}
