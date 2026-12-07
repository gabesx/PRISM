import { notFound } from "next/navigation";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewRegressionReport } from "@/lib/nav";
import { loadRegressionReport } from "@/lib/integrations/tcms/regression";
import RegressionReportView from "@/components/qa/RegressionReportView";

export const dynamic = "force-dynamic";

/**
 * Regression Report: the release-by-release regression execution report kept in TCMS (te-tcms, /tcms/reports), read through the TCMS API
 * integration configured in Settings. Read-only; nothing is stored here. te-tcms returns every release in one array, so the dashboard
 * filters, sorts and pages them in the browser.
 */
export default async function RegressionReportPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!canViewRegressionReport()) notFound();

  const result = await loadRegressionReport();
  if (!result.ok) return <RegressionReportView state={{ kind: "unavailable", reason: result.reason, canConfigure: hasPermission(user, "manage_settings") }} />;
  return <RegressionReportView state={{ kind: "ready", rows: result.rows }} />;
}
