// What every DORA figure means. The UI renders these as the calculation explanation; nothing here is a benchmark or a maturity label.

export type MetricKey = "deploymentFrequency" | "changeLeadTime" | "changeFailureRate" | "recoveryTime" | "reworkRate";
export type Definition = { title: string; formula: string; evidence: string; limitation: string };

export const DEFINITIONS: Record<MetricKey, Definition> = {
  deploymentFrequency: {
    title: "Deployment frequency",
    formula:
      "The number of production deployments whose FIRST success status falls in the period (half-open, UTC). One deployment is one row: several services or repositories count individually and several per day are fine. Deployments that ended in failure or error are counted separately and never in the frequency. Rollbacks (only where the source sets a rollback-of reference) are counted as deployments but flagged and reported separately. Counts are bucketed by day, week (Monday) or month in UTC.",
    evidence:
      "Needs deployment records with status history from the deployments dataset. Production means only the environments configured as production in settings; environments that are not classified are excluded and reported. A deployment with no terminal status in the data is incomplete: it is not counted and is reported.",
    limitation:
      "A success status is what the system that created the deployment record reported; it is not independently checked against the running service, and a merged PR or a passing CI run is never evidence of a deployment. The GitHub deployments API has no rollback reference, so rollbacks are not detected from GitHub data: a rollback appears as an ordinary deployment. If no environment is configured as production the metric is Unavailable, not zero. If deployment coverage is partial the value is shown as incomplete with the covered window; with no coverage it is Unavailable. Deployments that happened but were never reported to the source are invisible here.",
  },
  changeLeadTime: {
    title: "Change lead time",
    formula:
      "A change is a pull request when the commit is linked to one (through the PR's commit list or its merge commit, which covers squash merges), otherwise a bare commit. Start = the earliest commit time among the change's linked commits. End = the first production success time of a deployment whose commit set contains any of the change's commits (the merge commit included). Lead time = End minus Start, in hours. Reported as the median and the 90th percentile (nearest rank) with a histogram of the distribution; an average is never the headline.",
    evidence:
      "Needs commits (and pull requests where used) and deployment-to-commit associations. An association made from the deployed sha itself is observed; one rebuilt from a compare range is reconstructed. For a squash-merged PR with no stored original commits the start is the merge commit time, which hides the real commit times, so it is marked reconstructed. PR merge time is never used as the end or as a stand-in.",
    limitation:
      "Changes with no deployment association are excluded and counted (not yet deployed, or the association is missing), never counted as zero. A cherry-picked change has a different sha and is not associated with the deployment that carried its copy. Reverts (commit subject starts with Revert \") are flagged and excluded. Changes are evaluated as of the end of the period.",
  },
  changeFailureRate: {
    title: "Change failure rate",
    formula:
      "Eligible = production deployments with a terminal status (success, failure or error) in the period. A failure is a deployment whose terminal status is failure or error (direct deployment evidence) or a deployment with a qualifying incident link (an explicit link or a source reference). Rate = failures / eligible. Time-window candidates are listed separately and never counted. The breakdown separates failed deployments from incident-linked ones and is given per repository.",
    evidence:
      "Needs deployment coverage and incident coverage for the repositories in view. Without usable incident coverage the rate is Unknown (\"Incident attribution evidence is not available\"); the count of failed deployments is still shown on its own. With incident coverage and no links the rate is computed, so 0% is possible and the evidence is stated.",
    limitation:
      "An incident that nobody linked to a deployment is not attributed. A failure that was never recorded as a failed deployment or an incident is not seen. Repositories without incident coverage are left out of the rate and counted.",
  },
  recoveryTime: {
    title: "Failed deployment recovery time",
    formula:
      "For each qualifying failure that has a qualifying incident: the time from the incident's opened time to its resolved time, in hours (one observation per incident). Reported as the median and the 90th percentile (nearest rank) of completed recoveries with their count. Unresolved incidents are censored observations: reported as how many are unresolved and how long the oldest has been open so far, excluded from the median and never counted as zero.",
    evidence:
      "Needs an incident with an opened time linked to the failure by explicit evidence. A failed deployment with no incident has recovery Unknown and is counted as having no recovery evidence. Recovery is never inferred from the next successful deployment or from a CI run.",
    limitation:
      "Excluding unresolved incidents makes the median optimistic while some are still open: read it together with the censored list. Incident times are what the incident tool recorded.",
  },
  reworkRate: {
    title: "Rework rate",
    formula:
      "Not computed. The definition that would be used: the share of changes in the period that were later reverted or corrected by a change explicitly related to them (for example a stored revert link, or a defect-fix link between changes), over all changes deployed in the period.",
    evidence:
      "Becomes available when explicit relationships between changes are stored: revert links or a defect-fix link type recorded by the source. Follow-up commits, later edits to the same files or time proximity are not evidence of rework.",
    limitation: "No proxy is computed. Follow-up commits are deliberately not equated with rework.",
  },
};

export const REWORK_UNAVAILABLE = {
  status: "unavailable" as const,
  reason: "No explicit revert or defect-fix relationships between changes are stored, and follow-up commits are not treated as rework.",
  definition: DEFINITIONS.reworkRate.formula,
  requiredEvidence: DEFINITIONS.reworkRate.evidence,
};
