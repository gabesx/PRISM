import { notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { canViewLeaderboard } from "@/lib/nav";
import { getPerfConfig } from "@/lib/performance/config";
import { defaultStartDate } from "@/lib/performance/dates";
import LeaderboardView from "@/components/performance/LeaderboardView";

export const dynamic = "force-dynamic";

export default async function LeaderboardPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  // Belt-and-suspenders with nav + API: non-eligible roles get 404 (no enumeration).
  if (!canViewLeaderboard(user.role)) notFound();

  const cfg = await getPerfConfig();
  const start = defaultStartDate();

  return (
    <LeaderboardView
      defaultStartDate={start}
      cacheMinutes={cfg.cacheMinutesTeam}
      defaultBugBudget={cfg.bugBudgetPerSquad}
    />
  );
}
