import { DATASETS, type Dataset } from "../types";
import { unavailable, type DatasetAdapter, type DeploymentAdapter, type ProviderCapabilities, type ProviderId } from "./contracts";

// CONTRACT-ONLY adapters. They are registered so a run against them is explicit and recorded, but they are NOT implemented: no network
// request is made, nothing is stored, and every call returns Unavailable with the reason below. The runner turns that into coverage status
// "unavailable". Do not describe any of these as working integrations.

type Stub = { provider: ProviderId; datasets: Dataset[]; reason: string; summary: string };

const STUBS: Stub[] = [
  { provider: "gitlab", datasets: [...DATASETS], summary: "CONTRACT-ONLY. GitLab merge requests, pipelines and deployments are not implemented.", reason: "The GitLab adapter is contract-only: no GitLab integration exists in this product, so nothing can be ingested from GitLab." },
  { provider: "jenkins", datasets: ["pipelines"], summary: "CONTRACT-ONLY. Jenkins builds are not implemented.", reason: "The Jenkins adapter is contract-only: builds cannot be ingested." },
  { provider: "generic_deployment", datasets: ["deployments"], summary: "CONTRACT-ONLY. Deployments from a generic CD pipeline (anything other than the GitHub Deployments API) are not implemented.", reason: "No generic deployment source is configured: deployments from other CD tools cannot be ingested; only GitHub Deployments are supported." },
  { provider: "jira_incidents", datasets: ["incidents"], summary: "CONTRACT-ONLY. Incidents from Jira issues are not implemented.", reason: "No incident source is connected: Jira incident ingestion is contract-only. Incidents are never inferred from CI or deployment failures." },
  { provider: "pagerduty", datasets: ["incidents"], summary: "CONTRACT-ONLY. PagerDuty incidents are not implemented.", reason: "No incident source is connected: PagerDuty ingestion is contract-only. Incidents are never inferred from CI or deployment failures." },
];

export const STUB_CAPABILITIES: ProviderCapabilities[] = STUBS.map((s) => ({
  provider: s.provider,
  live: false,
  summary: s.summary,
  datasets: Object.fromEntries(s.datasets.map((d) => [d, { supplies: [], cannotSupply: [s.reason] }])),
}));

export function stubAdapter(provider: ProviderId, dataset: Dataset): DatasetAdapter<never> | DeploymentAdapter<never> {
  const s = STUBS.find((x) => x.provider === provider) ?? STUBS[0];
  const reason = s.datasets.includes(dataset) ? s.reason : `${provider} does not supply ${dataset}; the adapter is contract-only.`;
  const capabilities = STUB_CAPABILITIES.find((c) => c.provider === s.provider)!;
  const u = () => Promise.resolve(unavailable(s.provider, dataset, reason));
  return { provider: s.provider, dataset, live: false, capabilities, plan: u, fetchPage: u, expand: u, compare: u } as DeploymentAdapter<never>;
}
