import { getCurrentUser, hasPermission } from "@/lib/auth";
import { loadTcmsSettingsView } from "@/lib/integrations/tcms/settings";
import TcmsSettingsForm from "@/components/TcmsSettingsForm";

export const dynamic = "force-dynamic";

export default async function TcmsSettingsPage() {
  const user = await getCurrentUser();
  if (!user) return null; // layout already redirects

  if (!hasPermission(user, "manage_settings")) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="text-sm text-slate-500 mt-2">Test Case Management Integration is for administrators.</p>
      </div>
    );
  }

  return <TcmsSettingsForm initial={await loadTcmsSettingsView()} />;
}
