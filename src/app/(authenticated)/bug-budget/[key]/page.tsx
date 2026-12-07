import { notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { canViewBugBudget } from "@/lib/nav";
import IssueDetail from "@/components/bug-budget/IssueDetail";

export const dynamic = "force-dynamic";

export default async function BugBudgetIssuePage({ params }: { params: Promise<{ key: string }> }) {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!canViewBugBudget()) notFound();
  const { key } = await params;
  return <IssueDetail issueKey={key} />;
}
