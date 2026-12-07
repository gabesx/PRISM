import { getCurrentUser } from "@/lib/auth";
import { can, planningEnabled } from "@/lib/capacity/access";
import WorkforceView from "@/components/performance/workforce/WorkforceView";

export const dynamic = "force-dynamic";

export default async function WorkforceAnalysisPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!can(user, "capacity.view_squad")) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="mt-2 text-sm text-slate-500">Workforce Analysis is available to administrators, managers and supervisors.</p>
      </div>
    );
  }
  if (!(await planningEnabled("capacity"))) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">Workforce Analysis</h1>
        <p className="mt-2 text-sm text-slate-500">Capacity planning is switched off, and Workforce Analysis is built on it. An administrator can turn it on in Settings.</p>
      </div>
    );
  }
  return <WorkforceView />;
}
