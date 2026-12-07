import type { User } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { scopeFor, scopeSql, type Filters, type Scope } from "@/lib/performance/sprintAnalytics/load";

// Visibility for Phase 6, enforced in queries. Jira-derived data (defects, requirements, test executions) follows the SAME assignee scope as Phase 3
// sprint and release analytics: an issue is visible when its assignee is in the viewer's scope (unrestricted viewers: all). Test Completion Report
// content is available only to unrestricted viewers: the existing report permission model is broader than Phase 6 needs (it gates on
// access_performance alone), so Phase 6 fails closed rather than inherit it. That pre-existing exposure is documented, not changed.

export type QualityScope = { jira: Scope; restricted: boolean; reportsVisible: boolean };

export async function qualityScope(user: User, filters: Filters = {}): Promise<QualityScope> {
  const jira = await scopeFor(user, filters);
  // A squad filter narrows `allowed` for unrestricted viewers too, so restriction is judged on the viewer, not on the filter.
  const viewer = filters.squad ? await scopeFor(user, {}) : jira;
  return { jira, restricted: viewer.allowed !== null, reportsVisible: viewer.allowed === null };
}

/** Organisation-wide scope for authorised SYSTEM operations (persisting quality risk evaluations). Never used to render anything for a viewer. */
export const organisationQualityScope = (): QualityScope => ({ jira: { allowed: null, squads: [] }, restricted: false, reportsVisible: true });

/** SQL for "the issue is in this viewer's scope"; `ji` is the jira_issues alias (same fragment Phase 3 uses). */
export const issueScopeSql = (scope: QualityScope): Prisma.Sql => scopeSql(scope.jira);

/** Prisma where-fragment on jira_issues.assigneeId. */
export const issueScopeWhere = (scope: QualityScope): Record<string, unknown> => (scope.jira.allowed === null ? {} : { assigneeId: { in: scope.jira.allowed } });

export const canSeeIssue = (scope: QualityScope, assigneeId: number | null): boolean => scope.jira.allowed === null || (assigneeId !== null && scope.jira.allowed.includes(assigneeId));
