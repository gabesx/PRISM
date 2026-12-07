import { getCurrentUser } from "@/lib/auth";
import { can, deliveryEnabled } from "@/lib/delivery/access";
import PrFlowView from "@/components/performance/delivery/prs/PrFlowView";

export const dynamic = "force-dynamic";

export default async function PrFlowPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!can(user, "delivery.view")) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="mt-2 text-sm text-slate-500">Delivery metrics are available to administrators, managers and supervisors.</p>
      </div>
    );
  }
  if (!(await deliveryEnabled("metrics"))) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">PR &amp; Review Flow</h1>
        <p className="mt-2 text-sm text-slate-500">Delivery metrics are switched off. An administrator can turn them on in Settings.</p>
      </div>
    );
  }
  return <PrFlowView />;
}
