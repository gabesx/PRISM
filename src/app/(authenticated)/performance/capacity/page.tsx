import { getCurrentUser } from "@/lib/auth";
import { can, planningEnabled } from "@/lib/capacity/access";
import CapacityView from "@/components/performance/CapacityView";

export const dynamic = "force-dynamic";

export default async function CapacityPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!can(user, "capacity.view_squad")) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="mt-2 text-sm text-slate-500">Capacity planning is available to administrators, managers and supervisors.</p>
      </div>
    );
  }
  if (!(await planningEnabled("capacity"))) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">Capacity</h1>
        <p className="mt-2 text-sm text-slate-500">Capacity planning is switched off. An administrator can turn it on in Settings.</p>
      </div>
    );
  }
  return <CapacityView />;
}
