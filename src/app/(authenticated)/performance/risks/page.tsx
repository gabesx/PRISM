import { getCurrentUser, hasPermission } from "@/lib/auth";
import { can, planningEnabled } from "@/lib/capacity/access";
import { isAtlassianSiteUrl } from "@/lib/performance/atlassianUrl";
import { getPerfConfig } from "@/lib/performance/config";
import RisksView from "@/components/performance/RisksView";

export const dynamic = "force-dynamic";

export default async function RisksPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!hasPermission(user, "access_performance") || !can(user, "risks.view")) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="mt-2 text-sm text-slate-500">Risks are available to administrators, managers and supervisors.</p>
      </div>
    );
  }
  if (!(await planningEnabled("risks"))) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">Risks</h1>
        <p className="mt-2 text-sm text-slate-500">Risk intelligence is switched off. An administrator can turn it on in Settings.</p>
      </div>
    );
  }
  const site = (await getPerfConfig()).jiraUrl;
  return <RisksView jiraBaseUrl={isAtlassianSiteUrl(site) ? new URL(site).origin : null} />;
}
