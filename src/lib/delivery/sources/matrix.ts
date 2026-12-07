import type { Dataset } from "../types";

// Which providers and datasets are really connected. Only what is LIVE is fetched; the rest is a contract (the normalised shape exists and
// can hold rows) but nothing is ingested, or it is unavailable until a source is connected. Nothing here is inferred from stored data.

export type SourceStatus = "live" | "contract_only" | "unavailable";
export type MatrixCell = { dataset: Dataset; status: SourceStatus; note: string };
export type ProviderRow = { provider: string; label: string; cells: MatrixCell[] };

const live = (dataset: Dataset, note: string): MatrixCell => ({ dataset, status: "live", note });
const contract = (dataset: Dataset, note: string): MatrixCell => ({ dataset, status: "contract_only", note });
const none = (dataset: Dataset, note: string): MatrixCell => ({ dataset, status: "unavailable", note });

export const PROVIDER_MATRIX: readonly ProviderRow[] = [
  {
    provider: "github",
    label: "GitHub",
    cells: [
      live("pull_requests", "Pull requests, reviews and events via the GitHub API."),
      live("commits", "Commits on the default branch via the GitHub API."),
      live("pipelines", "GitHub Actions workflow runs and jobs."),
      live("deployments", "GitHub Deployments and their statuses."),
      none("incidents", "GitHub has no incident source."),
    ],
  },
  {
    provider: "gitlab",
    label: "GitLab",
    cells: [
      contract("pull_requests", "Contract only: nothing is fetched."),
      contract("commits", "Contract only: nothing is fetched."),
      contract("pipelines", "Contract only: nothing is fetched."),
      contract("deployments", "Contract only: nothing is fetched."),
      none("incidents", "No incident source is connected."),
    ],
  },
  {
    provider: "jenkins",
    label: "Jenkins",
    cells: [
      none("pull_requests", "Jenkins does not provide pull requests."),
      none("commits", "Jenkins does not provide commits."),
      contract("pipelines", "Contract only: nothing is fetched."),
      contract("deployments", "Contract only: nothing is fetched."),
      none("incidents", "No incident source is connected."),
    ],
  },
  {
    provider: "generic_deployment",
    label: "Generic deployment pipeline",
    cells: [
      none("pull_requests", "Not applicable."),
      none("commits", "Not applicable."),
      none("pipelines", "Not applicable."),
      contract("deployments", "Contract only: a deployment feed can be connected later."),
      none("incidents", "Not applicable."),
    ],
  },
  {
    provider: "incident_system",
    label: "Incident system",
    cells: [
      none("pull_requests", "Not applicable."),
      none("commits", "Not applicable."),
      none("pipelines", "Not applicable."),
      none("deployments", "Not applicable."),
      contract("incidents", "Contract only: no incident source is connected, so nothing is imported. Incident rows can only exist once a source is connected."),
    ],
  },
] as const;

/** Datasets a provider fetches today (LIVE cells only). */
export const liveDatasets = (provider: string): Dataset[] => PROVIDER_MATRIX.find((p) => p.provider === provider)?.cells.filter((c) => c.status === "live").map((c) => c.dataset) ?? [];

/** Incidents are unavailable while no provider has a LIVE incidents cell. */
export const incidentSourceConnected = (): boolean => PROVIDER_MATRIX.some((p) => p.cells.some((c) => c.dataset === "incidents" && c.status === "live"));
