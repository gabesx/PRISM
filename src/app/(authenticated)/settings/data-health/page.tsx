import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewDataHealth } from "@/lib/nav";
import { loadDataHealth, type DataHealthReport } from "@/lib/performance/dataHealthLoad";
import { canListRecords, qualityScopeFor } from "@/lib/performance/dataHealthAccess";
import DataHealthView from "@/components/DataHealthView";

export const dynamic = "force-dynamic";

export default async function DataHealthPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!hasPermission(user, "access_performance") || !canViewDataHealth(user.role)) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="text-sm text-slate-500 mt-2">Data Health is available to administrators and managers.</p>
      </div>
    );
  }

  let report: DataHealthReport | null = null;
  try {
    report = await loadDataHealth(new Date(), await qualityScopeFor(user));
  } catch (error) {
    console.error("Data Health page failed:", error);
  }
  return <DataHealthView report={report} canListRecords={await canListRecords(user)} />;
}
