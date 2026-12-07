import type { LoadMode, NormIssue } from "./issues";

/**
 * Columnar encoding for `issues_raw`. Repeated JSON keys on thousands of
 * NormIssue objects are what push the Redis payload over the 800 KB SET cap;
 * the values themselves are the same fields every consumer already reads.
 * `fromHistory` is not packed — nothing reads it outside fixtures.
 */
const ISSUE_KEYS = [
  "id",
  "issueKey",
  "summary",
  "createdDate",
  "updatedDate",
  "resolutionDate",
  "resolvedAt",
  "typeName",
  "priorityName",
  "severityName",
  "statusName",
  "statusCategory",
  "statusReferenceId",
  "projectKey",
  "serviceName",
  "parentKey",
  "parentSummary",
  "parentType",
  "labels",
  "assigneeId",
  "testerId",
  "assigneeName",
  "engineerName",
  "testerName",
  "ownerName",
  "reporterName",
  "storyPoint",
  "estimatedStoryPoint",
  "sprintCount",
  "sprintName",
  "inProgressSeconds",
  "actualStart",
  "actualEnd",
  "dueDate",
  "excluded",
] as const satisfies ReadonlyArray<keyof NormIssue>;

export type PackedIssueSet = {
  v: 3;
  mode: LoadMode;
  latestCreatedDate: string | null;
  issues: unknown[][];
};

export type IssueSet = {
  issues: NormIssue[];
  mode: LoadMode;
  latestCreatedDate: string | null;
};

function isPackedIssueSet(value: unknown): value is PackedIssueSet {
  if (!value || typeof value !== "object") return false;
  const v = value as PackedIssueSet;
  return v.v === 3 && Array.isArray(v.issues);
}

function packIssue(issue: NormIssue): unknown[] {
  return ISSUE_KEYS.map((key) => issue[key]);
}

function unpackIssue(row: unknown[]): NormIssue {
  const issue = { fromHistory: false } as NormIssue;
  for (let i = 0; i < ISSUE_KEYS.length; i++) {
    const val = row[i];
    (issue as unknown as Record<string, unknown>)[ISSUE_KEYS[i]] =
      val === undefined ? (ISSUE_KEYS[i] === "excluded" ? false : null) : val;
  }
  return issue;
}

export function packIssueSet(value: IssueSet): PackedIssueSet {
  return {
    v: 3,
    mode: value.mode,
    latestCreatedDate: value.latestCreatedDate,
    issues: value.issues.map(packIssue),
  };
}

export function unpackIssueSet(value: PackedIssueSet | IssueSet): IssueSet {
  if (isPackedIssueSet(value)) {
    return {
      mode: value.mode,
      latestCreatedDate: value.latestCreatedDate,
      issues: value.issues.map(unpackIssue),
    };
  }
  return value;
}
