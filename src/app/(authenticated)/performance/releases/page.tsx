import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewEngineeringSections } from "@/lib/nav";
import ReleaseAnalyticsView from "@/components/performance/ReleaseAnalyticsView";

export const dynamic = "force-dynamic";

export default async function ReleasesPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!hasPermission(user, "access_performance") || !canViewEngineeringSections(user.role)) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="mt-2 text-sm text-slate-500">Release analytics are available to administrators, managers and supervisors.</p>
      </div>
    );
  }
  return <ReleaseAnalyticsView isAdmin={user.role === "admin"} />;
}
