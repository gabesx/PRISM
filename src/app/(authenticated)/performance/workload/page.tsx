import { notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { canViewEngineeringSections } from "@/lib/nav";
import { defaultStartDate } from "@/lib/performance/dates";
import WorkloadView from "@/components/performance/WorkloadView";
import WorkloadTabs from "@/components/performance/WorkloadTabs";
import { can, planningEnabled } from "@/lib/capacity/access";
import { isAtlassianSiteUrl } from "@/lib/performance/atlassianUrl";
import { getPerfConfig } from "@/lib/performance/config";

export const dynamic = "force-dynamic";

export default async function PerformanceWorkloadPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!canViewEngineeringSections(user.role)) notFound();

  // Current-quarter default, same as Team Performance.
  const start = defaultStartDate();

  const overview = <WorkloadView defaultStartDate={start} isAdmin={user.role === "admin"} />;

  // Distribution tab: only when capacity planning is switched on and the viewer may see squad-level workload; otherwise the page is unchanged.
  if ((await planningEnabled("capacity")) && can(user, "capacity.view_squad")) {
    const site = (await getPerfConfig()).jiraUrl;
    return <WorkloadTabs jiraBaseUrl={isAtlassianSiteUrl(site) ? new URL(site).origin : null}>{overview}</WorkloadTabs>;
  }
  return overview;
}
