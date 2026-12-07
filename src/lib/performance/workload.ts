// Workload page — pure Jira capacity helpers (see docs/plan-workload.md).
//
// Two cuts of the same issue set as Team Performance: assignee *squad* (from the
// roster) and each issue's *project key*. The WIP matrix sums in-progress
// effective SP per (squad, project); the AND lock intersects the two axes.

const UNASSIGNED = "Unassigned";

const label = (raw: string | null | undefined): string => (raw ?? "").trim() || UNASSIGNED;

export type WipCell = { squad: string; project: string; points: number; issueCount: number };

export type WorkloadPerson = {
  userId: number;
  name: string;
  role: string | null;
  level: string | null;
  tribe: string | null;
  githubLogin: string | null;
  squad: string;
  primaryProject: string | null;
  utilizationStatus:
    | "UNDER_UTILIZED"
    | "AS_EXPECTED"
    | "OVER_UTILIZED"
    | "UNKNOWN"
    | null;
  utilizationRatio: number | null;
  expectedPoints: number;
  completedPoint: number;
  wipIssues: number;
  wipSp: number;
  totalSp: number;
};

// null = all; a non-null array is an OR set within that axis (squad OR squad),
// AND'd across axes (matching squad set AND matching project set).
export type WorkloadLock = { squad: string[] | null; project: string[] | null };

type Workflow = "done" | "in_progress" | "backlog";

type MatrixIssue = {
  assigneeId: number | null;
  projectKey: string | null;
  workflow: Workflow;
  points: number;
};

/**
 * Sum effective SP for one workflow into a squad × project matrix. Squad comes
 * from `squadByUserId` (roster); unmapped/blank squads and blank project keys
 * both fall under "Unassigned". Only issues in the requested `workflow`
 * contribute. Issues without an assignee are skipped (no squad to place them
 * under). Cells are non-zero only; the API zero-fills the visible grid.
 */
export function buildMatrix(
  issues: MatrixIssue[],
  squadByUserId: Map<number, string | null>,
  workflow: Workflow
): { squads: string[]; projects: string[]; cells: WipCell[] } {
  const byKey = new Map<string, WipCell>();
  const squads = new Set<string>();
  const projects = new Set<string>();

  for (const issue of issues) {
    if (issue.assigneeId == null) continue;
    if (issue.workflow !== workflow) continue;
    const squad = label(squadByUserId.get(issue.assigneeId));
    const project = label(issue.projectKey);
    squads.add(squad);
    projects.add(project);
    const key = `${squad} ${project}`;
    let cell = byKey.get(key);
    if (!cell) {
      cell = { squad, project, points: 0, issueCount: 0 };
      byKey.set(key, cell);
    }
    cell.points += issue.points;
    cell.issueCount += 1;
  }

  return {
    squads: [...squads].sort(),
    projects: [...projects].sort(),
    cells: [...byKey.values()],
  };
}

/** In-progress (WIP) squad × project matrix — the capacity grid. */
export function buildWipMatrix(
  issues: MatrixIssue[],
  squadByUserId: Map<number, string | null>
): { squads: string[]; projects: string[]; cells: WipCell[] } {
  return buildMatrix(issues, squadByUserId, "in_progress");
}

/** Keep cells matching the lock: squad in the set if set, project in the set
 *  if set (AND across axes, OR within an axis). */
export function filterCells(cells: WipCell[], lock: WorkloadLock): WipCell[] {
  return cells.filter(
    (c) =>
      (lock.squad === null || lock.squad.includes(c.squad)) &&
      (lock.project === null || lock.project.includes(c.project))
  );
}

/**
 * Does a person belong in the current lock? Their squad must be in the squad
 * lock set (when set), and at least one of the projects they touched must be
 * in the project lock set (when set). Both unlocked → everyone touches.
 */
export function personTouchesLock(
  personSquad: string,
  issueProjects: string[],
  lock: WorkloadLock
): boolean {
  if (lock.squad !== null && !lock.squad.includes(personSquad)) return false;
  if (lock.project !== null && !issueProjects.some((p) => lock.project!.includes(p))) return false;
  return true;
}
