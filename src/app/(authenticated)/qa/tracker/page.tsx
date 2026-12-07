import { notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { canViewQaTracker } from "@/lib/nav";
import QaTrackerView from "@/components/performance/QaTrackerView";

export const dynamic = "force-dynamic";

export default async function QaTrackerPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!canViewQaTracker()) notFound();

  return <QaTrackerView />;
}
