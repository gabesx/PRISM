import { getCurrentUser, hasPermission } from "@/lib/auth";
import { can, planningEnabled } from "@/lib/capacity/access";
import ForecastView from "@/components/performance/ForecastView";

export const dynamic = "force-dynamic";

export default async function ForecastPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!hasPermission(user, "access_performance") || !can(user, "forecast.run")) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="mt-2 text-sm text-slate-500">Forecasting is available to administrators, managers and supervisors.</p>
      </div>
    );
  }
  if (!(await planningEnabled("forecast"))) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">Forecast</h1>
        <p className="mt-2 text-sm text-slate-500">Forecasting is switched off. An administrator can turn it on in Settings.</p>
      </div>
    );
  }
  return <ForecastView />;
}
