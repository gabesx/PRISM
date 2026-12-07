import { notFound } from "next/navigation";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewBugBudget } from "@/lib/nav";
import BugBudgetDashboard from "@/components/bug-budget/BugBudgetDashboard";

export const dynamic = "force-dynamic";

export default async function BugBudgetPage() {
  const user = await getCurrentUser();
  if (!user) return null; // layout already redirects
  if (!canViewBugBudget()) notFound();
  return <BugBudgetDashboard canManageSettings={hasPermission(user, "manage_settings")} />;
}
