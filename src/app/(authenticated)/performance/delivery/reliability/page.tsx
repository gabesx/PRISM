import { getCurrentUser } from "@/lib/auth";
import { can, deliveryEnabled } from "@/lib/delivery/access";
import ReliabilityView from "@/components/performance/delivery/reliability/ReliabilityView";

export const dynamic = "force-dynamic";

export default async function ReliabilityPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!can(user, "delivery.view")) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="mt-2 text-sm text-slate-500">Delivery reliability is available to administrators, managers and supervisors.</p>
      </div>
    );
  }
  if (!(await deliveryEnabled("reliability"))) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">Delivery reliability</h1>
        <p className="mt-2 text-sm text-slate-500">Delivery reliability is switched off. An administrator can turn it on in Settings.</p>
      </div>
    );
  }
  return <ReliabilityView />;
}
