import { notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { canViewEngineeringSections } from "@/lib/nav";
import { defaultStartDate, todayStr } from "@/lib/performance/dates";
import PerformanceTrendsView from "@/components/performance/PerformanceTrendsView";

export const dynamic = "force-dynamic";

export default async function PerformanceTrendsPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!canViewEngineeringSections(user.role)) notFound();

  const start = defaultStartDate();

  return <PerformanceTrendsView startDate={start} endDate={todayStr()} />;
}
