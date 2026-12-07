import type { Dataset } from "../types";
import type { DatasetAdapter, DeploymentAdapter, ProviderCapabilities, ProviderId } from "./contracts";
import { GITHUB_CAPABILITIES, githubCommits, githubDeployments, githubPipelines, githubPullRequests } from "./githubAdapter";
import type { GithubClient } from "./githubClient";
import { STUB_CAPABILITIES, stubAdapter } from "./stubs";

// Which adapter serves a (dataset, repository provider) pair. Only GitHub repositories on pull_requests/commits/pipelines/deployments reach a
// live adapter. Everything else resolves to a registered contract-only stub that returns Unavailable. Incidents are always a stub.

const LIVE: Partial<Record<Dataset, DatasetAdapter<never, GithubClient>>> = {
  pull_requests: githubPullRequests as unknown as DatasetAdapter<never, GithubClient>,
  commits: githubCommits as unknown as DatasetAdapter<never, GithubClient>,
  pipelines: githubPipelines as unknown as DatasetAdapter<never, GithubClient>,
  deployments: githubDeployments as unknown as DatasetAdapter<never, GithubClient>,
};

const STUB_FOR_PROVIDER: Record<string, ProviderId> = { gitlab: "gitlab" };
const STUB_FOR_DATASET: Partial<Record<Dataset, ProviderId>> = { pipelines: "jenkins", deployments: "generic_deployment", incidents: "jira_incidents" };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyAdapter = DatasetAdapter<any, any> & Partial<Pick<DeploymentAdapter<any>, "compare">>;

export function resolveAdapter(dataset: Dataset, repoProvider: string): AnyAdapter {
  if (repoProvider === "github" && LIVE[dataset]) return LIVE[dataset] as AnyAdapter;
  const p = STUB_FOR_PROVIDER[repoProvider] ?? STUB_FOR_DATASET[dataset] ?? "gitlab";
  return stubAdapter(p, dataset) as AnyAdapter;
}

/** Every registered adapter's declaration (live first), for the API and the documentation. */
export const allCapabilities = (): ProviderCapabilities[] => [GITHUB_CAPABILITIES, ...STUB_CAPABILITIES];
