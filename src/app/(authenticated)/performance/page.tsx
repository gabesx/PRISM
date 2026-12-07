import { getPerfConfig } from "@/lib/performance/config";
import { defaultStartDate } from "@/lib/performance/dates";
import { getCurrentUser } from "@/lib/auth";
import TeamDashboard from "@/components/performance/TeamDashboard";

export const dynamic = "force-dynamic";

export default async function PerformancePage() {
  // Auth + access_performance enforced by (authenticated)/layout.
  const user = await getCurrentUser();
  if (!user) return null;

  const isAdmin = user.role === "admin";

  const cfg = await getPerfConfig();
  // The default period is the current calendar quarter (Q1 in Jan-Mar, Q2 in Apr-Jun, ...), so it follows the date by itself.
  // The filter can still be changed to any range.
  const start = defaultStartDate();

  return (
    <TeamDashboard
      defaultStartDate={start}
      isAdmin={isAdmin}
      role={user.role}
      perPage={cfg.listPerPage}
      cacheMinutes={cfg.cacheMinutesTeam}
      showKpiStatus={cfg.showKpiStatus}
      backfillEnabled={isAdmin && process.env.ALLOW_WEB_MIGRATE === "true"}
    />
  );
}
