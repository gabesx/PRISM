import { notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { canViewQaRituals } from "@/lib/nav";
import { defaultStartDate } from "@/lib/performance/dates";
import QaRitualsView from "@/components/performance/QaRitualsView";

export const dynamic = "force-dynamic";

export default async function QaRitualsPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!canViewQaRituals()) notFound();

  const start = defaultStartDate();

  return <QaRitualsView defaultStartDate={start} />;
}
