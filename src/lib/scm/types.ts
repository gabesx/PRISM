export type ScmEventKind = "pr" | "mr" | "commit" | "issue" | "comment";

export type NormalizedScmEvent = {
  provider: "github";
  repositoryExternalId: string;
  repositoryFullName: string;
  repositoryWebUrl: string | null;
  repositoryDefaultBranch: string | null;
  repositoryArchived: boolean;
  externalId: string | null;
  kind: ScmEventKind;
  state: string | null;
  title: string | null;
  url: string | null;
  authorEmail: string | null;
  authorName: string | null;
  authorHandle: string | null;
  occurredAt: string;
  metadata?: Record<string, unknown>;
};

export type ProviderCollectionFlags = {
  prs: boolean;
  commits: boolean;
  issues: boolean;
  comments: boolean;
};
