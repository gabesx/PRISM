import { notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { canViewEngineeringSections } from "@/lib/nav";
import { defaultStartDate } from "@/lib/performance/dates";
import GithubDashboardView from "@/components/performance/GithubDashboardView";

export const dynamic = "force-dynamic";

export default async function PerformanceDashboardPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!canViewEngineeringSections(user.role)) notFound();

  const start = defaultStartDate();

  return <GithubDashboardView defaultStartDate={start} />;
}
