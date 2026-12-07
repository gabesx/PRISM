import { getCurrentUser } from "@/lib/auth";
import { can, deliveryEnabled } from "@/lib/delivery/access";
import SettingsFrame from "@/components/SettingsFrame";
import SourcesView from "@/components/performance/delivery/sources/SourcesView";

export const dynamic = "force-dynamic";

export default async function DeliverySourcesPage() {
  return <SettingsFrame>{await content()}</SettingsFrame>;
}

async function content() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!can(user, "delivery.view")) {
    return (
      <div className="mx-auto max-w-3xl rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="mt-2 text-sm text-slate-500">Delivery sources are available to administrators, managers and supervisors.</p>
      </div>
    );
  }
  if (!(await deliveryEnabled("metrics"))) {
    return (
      <div className="mx-auto max-w-3xl rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <h1 className="text-lg font-semibold text-slate-900">Delivery Sources</h1>
        <p className="mt-2 text-sm text-slate-500">Delivery intelligence is switched off. An administrator can turn it on in Settings.</p>
      </div>
    );
  }
  return <SourcesView />;
}
