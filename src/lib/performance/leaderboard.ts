import type { PerfConfig } from "./config";
import { isQaUser } from "./issues";
import type { TeamRow } from "./team";
import { rollupBy } from "./team";

export type LeaderboardEntry = {
  user_id: number;
  name: string;
  squad: string | null;
  tribe: string | null;
  role: string | null;
  completed_point: number;
  completed_task: number;
  defect_count: number;
  bug_count: number;
  score: number;
};

export type SquadBugBudget = {
  key: string;
  member_count: number;
  bug_count: number;
  budget: number;
  over_budget: boolean;
};

const TOP_N = 10;

/** Rank team rows for the Leaderboard surface (Phase 3). */
export function buildLeaderboard(args: {
  rows: TeamRow[];
  cfg: PerfConfig;
  /** Optional division map for accurate QA detection (roster). */
  divisionOf?: Map<number, string>;
}): {
  top_completers: LeaderboardEntry[];
  top_qa: LeaderboardEntry[];
  squad_bug_budgets: SquadBugBudget[];
} {
  const { rows, cfg, divisionOf } = args;
  const budget = cfg.bugBudgetPerSquad;

  const toEntry = (r: TeamRow): LeaderboardEntry => ({
    user_id: r.user_id,
    name: r.name,
    squad: r.squad,
    tribe: r.tribe,
    role: r.role,
    completed_point: r.completed_point,
    completed_task: r.completed_task,
    defect_count: r.defect_count,
    bug_count: r.bug_count,
    score: r.score,
  });

  const top_completers = [...rows]
    .sort((a, b) => b.completed_point - a.completed_point || a.name.localeCompare(b.name))
    .slice(0, TOP_N)
    .map(toEntry);

  const qaRows = rows.filter((r) => {
    const division = divisionOf?.get(r.user_id) ?? r.role;
    return isQaUser(division, r.role, cfg);
  });
  const top_qa = [...qaRows]
    .sort((a, b) => b.defect_count - a.defect_count || a.name.localeCompare(b.name))
    .slice(0, TOP_N)
    .map(toEntry);

  const squad_bug_budgets = rollupBy(rows, "squad")
    .map((s) => ({
      key: s.key,
      member_count: s.member_count,
      bug_count: s.bug_count,
      budget,
      // budget 0 = disabled (never over); otherwise flag when count exceeds budget
      over_budget: budget > 0 && s.bug_count > budget,
    }))
    .sort((a, b) => b.bug_count - a.bug_count || a.key.localeCompare(b.key));

  return { top_completers, top_qa, squad_bug_budgets };
}
