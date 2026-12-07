import type { Attempt } from "./engine";

// Evidence rows for the CI/CD drilldowns: pure selection, stable ordering, no people (runs carry no author).

export const CI_DRILL_KINDS = ["failures", "slow", "retries", "all"] as const;
export type CiDrillKind = (typeof CI_DRILL_KINDS)[number];

export type CiRow = {
  repositoryId: number; repository: string; workflow: string; runId: string; attempt: number; branch: string | null; event: string | null; headSha: string | null;
  status: string; conclusion: string | null; outcome: Attempt["cls"]; createdAt: string; queueMinutes: number | null; durationMinutes: number | null;
};

export function selectRuns(all: Attempt[], kind: CiDrillKind): Attempt[] {
  const tie = (a: Attempt, b: Attempt) => a.repository.localeCompare(b.repository) || (a.workflow ?? "").localeCompare(b.workflow ?? "") || a.externalId.localeCompare(b.externalId) || a.attempt - b.attempt;
  switch (kind) {
    case "failures": return all.filter((a) => a.cls === "failed").sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || tie(a, b));
    case "slow": return all.filter((a) => a.durationMinutes !== null).sort((a, b) => (b.durationMinutes as number) - (a.durationMinutes as number) || tie(a, b));
    case "retries": {
      const count = new Map<string, number>();
      for (const a of all) count.set(`${a.repositoryId}|${a.externalId}`, (count.get(`${a.repositoryId}|${a.externalId}`) ?? 0) + 1);
      return all.filter((a) => (count.get(`${a.repositoryId}|${a.externalId}`) ?? 0) > 1).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || tie(a, b));
    }
    default: return [...all].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || tie(a, b));
  }
}

export const toCiRow = (a: Attempt): CiRow => ({
  repositoryId: a.repositoryId, repository: a.repository, workflow: a.workflow ?? "(unnamed workflow)", runId: a.externalId, attempt: a.attempt, branch: a.branch ?? null, event: a.event ?? null, headSha: a.headSha,
  status: a.status, conclusion: a.conclusion, outcome: a.cls, createdAt: a.createdAt.toISOString(), queueMinutes: a.queueMinutes, durationMinutes: a.durationMinutes,
});
