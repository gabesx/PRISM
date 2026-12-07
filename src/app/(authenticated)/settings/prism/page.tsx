import { getCurrentUser } from "@/lib/auth";
import PrismSettings from "@/components/prism/PrismSettings";
import { hasCapability } from "@/lib/prism/access";
import { healthSnapshot } from "@/lib/prism/installations";

export const dynamic = "force-dynamic";

export default async function PrismSettingsPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  // The performance shell lets a person with prism_manage open this one page even without access_performance (see the authenticated layout); the
  // capability is what this page needs.
  if (!hasCapability(user, "prism_manage")) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="text-sm text-slate-500 mt-2">PRISM Integration is for administrators of the GitHub integration.</p>
      </div>
    );
  }
  return <PrismSettings initialHealth={await healthSnapshot()} />;
}
