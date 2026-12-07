import type { ApiArea, EndpointDoc } from "../types";

// Delivery (Phase 5) and Quality (Phase 6) endpoints. Both modules share one front door (lib/delivery/gate.ts, lib/quality/gate.ts): session, then capability,
// then the module's feature switch, then the viewer's scope. The capability is checked BEFORE the switch, so a caller without it gets 403 whether or not the
// switch is on; a permitted caller gets 404 "This feature is switched off." while it is off. Every capability also requires `access_performance`.
// Default grants: delivery — admin all; manager view, view_evidence, manage_risks; supervisor view. quality — admin all; manager view, view_evidence, classify,
// snapshot, manage_risks; supervisor view. Any capability can be granted per user as an extra permission (delivery_<name> / quality_<name>, e.g. "delivery_configure").

const DGATE = (cap: string, flag: "metrics" | "reliability" | "ingestion"): string[] => [
  `Requires the ${cap} capability (and access_performance).`,
  `Returns 404 "This feature is switched off." while delivery.${flag}_enabled is not on.`,
];
const QGATE = (cap: string, flag: "metrics" | "release" | "ingestion"): string[] => [
  `Requires the ${cap} capability (and access_performance).`,
  `Returns 404 "This feature is switched off." while quality.${flag}_enabled is not on.`,
];
const D_SCOPE = "Limited to the repositories the viewer may see (repository scope); the response says whether it was restricted.";
const Q_SCOPE = "Limited to the projects, squads and releases the viewer may see; the response says whether it was restricted.";
const RANGE = "from and to (YYYY-MM-DD, inclusive, at most 366 days) are required; otherwise 422.";
const UNRESTRICTED = "Only viewers who can see everyone (unrestricted visibility); a restricted viewer is refused.";
const NEVER_CACHED = "Responses are never cached (private, no-store).";

const dview = (e: Omit<EndpointDoc, "access" | "restrictions"> & { restrictions?: string[]; cap?: string; flag?: "metrics" | "reliability" | "ingestion"; scope?: boolean }): EndpointDoc => {
  const cap = e.cap ?? "delivery.view";
  const { restrictions, cap: _c, flag, scope, ...rest } = e;
  void _c;
  return { ...rest, access: "capability", restrictions: [...DGATE(cap, flag ?? "metrics"), ...(scope === false ? [] : [D_SCOPE]), ...(restrictions ?? []), NEVER_CACHED], deniedAs: "403 without the capability; 404 when the module switch is off or the repository/squad is outside the viewer's scope." };
};
const qview = (e: Omit<EndpointDoc, "access" | "restrictions"> & { restrictions?: string[]; cap?: string; flag?: "metrics" | "release" | "ingestion"; scope?: boolean }): EndpointDoc => {
  const cap = e.cap ?? "quality.view";
  const { restrictions, cap: _c, flag, scope, ...rest } = e;
  void _c;
  return { ...rest, access: "capability", restrictions: [...QGATE(cap, flag ?? "metrics"), ...(scope === false ? [] : [Q_SCOPE]), ...(restrictions ?? []), NEVER_CACHED], deniedAs: "403 without the capability; 404 when the module switch is off or the item is outside the viewer's scope." };
};

const DELIVERY_METRICS: EndpointDoc[] = [
  dview({ method: "GET", path: "/api/performance/delivery/overview", summary: "Delivery Overview figures: delivery metrics, data coverage and setup state.", inputs: ["from, to (required)", "repository, squad"], restrictions: [RANGE, "Reports whether the viewer may configure (delivery.configure) so the page can show setup actions."] }),
  dview({ method: "GET", path: "/api/performance/delivery/dora", summary: "DORA summary and trends (deployment frequency, lead time, failure rate, recovery): aggregates only.", inputs: ["from, to, repository, squad and the other DORA filters"], restrictions: ["Never returns evidence rows; those are behind the drilldown.", "Reports whether the viewer holds delivery.view_evidence."] }),
  dview({ method: "GET", path: "/api/performance/delivery/dora/drilldown", cap: "delivery.view_evidence", summary: "Paginated source evidence behind the DORA figures (deployments, changes, failures, candidates).", inputs: ["kind = deployments | changes | failures | candidates (required)", "page, pageSize"], restrictions: ["The total is counted after visibility and filters."] }),
  dview({ method: "GET", path: "/api/performance/delivery/prs", summary: "PR & Review Flow summary: lifecycle, review waiting and aging (aggregates only).", inputs: ["from, to, repository, squad and related filters"], restrictions: ["Reports whether the viewer holds delivery.view_evidence."] }),
  dview({ method: "GET", path: "/api/performance/delivery/prs/drilldown", cap: "delivery.view_evidence", summary: "Paginated pull request rows behind the PR flow figures.", inputs: ["kind = awaiting | open | opened | merged | abandoned", "page, pageSize (max 100)", "the summary filters"] }),
  dview({ method: "GET", path: "/api/performance/delivery/ci", summary: "CI/CD Health summary: pipeline success, duration and flaky candidates (aggregates only).", inputs: ["from, to, repository, squad, bucket, minSample, failureRuns, flakyCommits"], restrictions: ["Reports whether the viewer holds delivery.view_evidence."] }),
  dview({ method: "GET", path: "/api/performance/delivery/ci/drilldown", cap: "delivery.view_evidence", summary: "Paginated pipeline-run evidence (failures, slow runs, retries).", inputs: ["kind = failures | slow | retries | all", "workflow (max 200 chars, no control characters)", "page, pageSize (max 100)", "the summary filters"] }),
  dview({ method: "GET", path: "/api/performance/delivery/incidents", summary: "List incidents visible to the viewer with their deployment links and time-window candidates.", restrictions: ["Candidates by time window never count as qualifying links.", "There is no incident import."] }),
  dview({ method: "POST", path: "/api/performance/delivery/incidents/link", cap: "delivery.configure", summary: "Link an incident to a deployment as an explicit link.", inputs: ["body: incidentId, deploymentId, evidence = \"explicit_link\""], restrictions: ["JSON body required; invalid body is 422."] }),
  dview({ method: "DELETE", path: "/api/performance/delivery/incidents/link", cap: "delivery.configure", summary: "Remove an explicit incident-to-deployment link made here.", inputs: ["body: incidentId, deploymentId"], restrictions: ["Only links made through the explicit-link endpoint can be removed."] }),
];

const DELIVERY_RELIABILITY: EndpointDoc[] = [
  dview({ method: "GET", path: "/api/performance/delivery/reliability", flag: "reliability", summary: "Reliability page data: delivery flow, bottlenecks and stored delivery risks.", restrictions: ["Incident and evidence parts need delivery.view_evidence.", "Stored risks are shown to unrestricted viewers only; a restricted viewer gets none plus a note to run a live preview.", "Reports whether the viewer may manage risks (delivery.manage_risks and unrestricted) and configure rules."] }),
  dview({ method: "PATCH", path: "/api/performance/delivery/reliability", cap: "delivery.manage_risks", flag: "reliability", summary: "Acknowledge, dismiss, resolve or reopen a stored delivery risk.", inputs: ["body: action = acknowledge | dismiss | resolve | reopen, id, version (integers), reason?, note?"], restrictions: [UNRESTRICTED, "version must match (optimistic concurrency); invalid body is 400, unknown action 422."] }),
  dview({ method: "POST", path: "/api/performance/delivery/reliability/evaluate", flag: "reliability", summary: "Evaluate the enabled delivery rules: a live preview, or stored risks when persist is true.", inputs: ["body: persist? (boolean)"], restrictions: ["Without persist it is a read-only preview over what the viewer can see and writes nothing.", "persist=true additionally needs delivery.manage_risks AND an unrestricted viewer, otherwise 403.", "Explicit action only; nothing schedules it and no notification is sent.", "Evidence is shown only with delivery.view_evidence."] }),
  dview({ method: "GET", path: "/api/performance/delivery/reliability/flow/drilldown", cap: "delivery.view_evidence", flag: "reliability", summary: "Paginated evidence rows (one per pull request opened in the period) with every flow stage and its status.", inputs: ["stage, status (must be known values, else 422)", "page, pageSize"] }),
  dview({ method: "GET", path: "/api/performance/delivery/reliability/history", cap: "delivery.view_evidence", flag: "reliability", summary: "Lifecycle history of one stored delivery risk.", inputs: ["id (positive integer, else 400)"], restrictions: [UNRESTRICTED] }),
  dview({ method: "GET", path: "/api/performance/delivery/reliability/rules", flag: "reliability", summary: "Read the delivery rule definitions and their thresholds.", restrictions: ["Reports whether the viewer may configure (delivery.configure)."] }),
  dview({ method: "PUT", path: "/api/performance/delivery/reliability/rules", cap: "delivery.configure", flag: "reliability", summary: "Save rule thresholds and which rules are enabled.", restrictions: ["Rules stay off until switched on here.", "Each save is audited (category delivery) with before and after."] }),
];

const DELIVERY_SOURCES: EndpointDoc[] = [
  dview({ method: "GET", path: "/api/performance/delivery/sources", summary: "List repositories with their squad mapping, coverage and freshness.", inputs: ["q (max 100 chars)", "page, pageSize"] }),
  dview({ method: "GET", path: "/api/performance/delivery/sources/environments", summary: "Read which environment names count as production and non-production.", restrictions: ["Names are never classified automatically."] }),
  dview({ method: "PUT", path: "/api/performance/delivery/sources/environments", cap: "delivery.configure", summary: "Set the production and non-production environment names.", inputs: ["body: production: string[], nonProduction: string[]"] }),
  dview({ method: "GET", path: "/api/performance/delivery/sources/mappings", summary: "Squad-mapping history of one repository.", inputs: ["repositoryId (required, positive integer, else 422)"], restrictions: ["Visible repositories only."] }),
  dview({ method: "POST", path: "/api/performance/delivery/sources/mappings", cap: "delivery.configure", summary: "Map a repository to a squad from a date; the previous open mapping ends the day before.", inputs: ["body: repositoryId, squad, effectiveFrom"], restrictions: ["Done in one transaction."] }),
  dview({ method: "PATCH", path: "/api/performance/delivery/sources/mappings", cap: "delivery.configure", summary: "End an open repository-to-squad mapping.", inputs: ["body: id, effectiveTo? (default today)"] }),
  dview({ method: "DELETE", path: "/api/performance/delivery/sources/mappings", cap: "delivery.configure", summary: "Delete a mapping that has not started yet.", inputs: ["id (query)"], restrictions: ["A mapping that has started cannot be deleted; end it instead."] }),
  dview({ method: "GET", path: "/api/performance/delivery/ingest", cap: "delivery.ingest", flag: "ingestion", summary: "List recent ingestion runs (at most 50) and what each registered adapter can and cannot supply.", restrictions: ["Runs of repositories outside the viewer's scope are not listed."] }),
  dview({ method: "POST", path: "/api/performance/delivery/ingest", cap: "delivery.ingest", flag: "ingestion", summary: "Start a bounded manual ingestion run for one repository and dataset (or a dry run).", inputs: ["body: dataset, repositoryId, from, to (YYYY-MM-DD, at most 366 days), mode = execute | dry_run, requestBudget? (1..5000, default 200)"], restrictions: ["Nothing is ever fetched while delivery.ingestion_enabled is off.", "Unknown body fields are refused (422); a repository outside scope is 404."] }),
  dview({ method: "PATCH", path: "/api/performance/delivery/ingest", cap: "delivery.ingest", flag: "ingestion", summary: "Pause, stop or resume an ingestion run.", inputs: ["body: id, action = pause | stop | resume"], restrictions: ["Runs without a repository can be controlled only by a viewer with no repository restriction.", "Only a running run can be paused or stopped, otherwise 409; a run outside scope is 404."] }),
];

const QUALITY_METRICS: EndpointDoc[] = [
  qview({ method: "GET", path: "/api/performance/quality/overview", summary: "Quality Overview: coverage, defects, evidence and setup state for the viewer's scope.", inputs: ["from, to (required)", "project", "squad", "release (version id)"], restrictions: [RANGE] }),
  qview({ method: "GET", path: "/api/performance/quality/coverage", summary: "Test Coverage summary: requirement and execution coverage.", inputs: ["project, squad, release, from, to, basis"], restrictions: ["A filter outside the viewer's options is 404.", "Reports whether the viewer holds quality.view_evidence and may save a snapshot (quality.snapshot and unrestricted)."] }),
  qview({ method: "GET", path: "/api/performance/quality/coverage/tcms", summary: "The TCMS section of Test Coverage: requirements matched to TCMS test cases with their latest results, and TCMS execution progress.", inputs: ["project, squad, release, from, to, basis", "refresh=1 (rebuild the cached TCMS copy; needs quality.view_evidence and is honoured at most once a minute)"], restrictions: ["A filter outside the viewer's options is 404.", "TCMS is read on the server through the shared, cached client; the browser never calls TCMS and no TCMS credential is returned.", "TCMS data reaches a viewer only joined to requirements that viewer may see; the TCMS-wide execution progress is for unrestricted viewers only.", "An unreachable, slow or unconfigured TCMS is a stated state (unavailable, warming or stale with the age of the last copy), never zeros, and never fails the Jira-based figures."] }),
  qview({ method: "GET", path: "/api/performance/quality/coverage/drilldown", cap: "quality.view_evidence", summary: "Paginated issues, tests or executions behind the coverage figures.", inputs: ["kind (validated list, including tcms-requirements), bucket (must fit the kind)", "page, pageSize (max 100)", "the summary filters"] }),
  qview({ method: "POST", path: "/api/performance/quality/coverage/snapshots", cap: "quality.snapshot", summary: "Save an immutable coverage snapshot.", inputs: ["body: exactly one of project, squad or release; from?, to?, basis?"], restrictions: [UNRESTRICTED + " (403 otherwise).", "Insert-only: the same inputs return the existing rows with created=false.", "Text fields must be text (422)."] }),
];

const DEFECTS: EndpointDoc[] = [
  qview({ method: "GET", path: "/api/performance/quality/defects", summary: "Defect Intelligence summary: trends, aging, reopen and escapes.", restrictions: ["Reports whether the viewer may view evidence and classify."] }),
  qview({ method: "GET", path: "/api/performance/quality/defects/drilldown", cap: "quality.view_evidence", summary: "Paginated defect rows (the assignee appears only here).", inputs: ["kind = list | aging | reopened | escapes | suggestions | patterns", "critical=1 (aging)", "patternKind = epic | service | label with patternValue", "page, pageSize (max 100)", "the summary filters"] }),
  qview({ method: "GET", path: "/api/performance/quality/defects/history", cap: "quality.view_evidence", summary: "Classification history of one defect.", inputs: ["defectKey (required, e.g. ABC-123)"], restrictions: ["A hidden defect and a missing one are both 404."] }),
  qview({ method: "POST", path: "/api/performance/quality/defects/classify", cap: "quality.classify", summary: "Classify a defect (stage, production impact) with written evidence; supersedes the current classification.", inputs: ["body: defectKey, stage, productionImpact, releaseVersionId?, basis"], restrictions: ["A defect the viewer cannot see is 404, exactly like a missing one.", "A concurrent classification of the same defect returns 409."] }),
];

const RELEASE_QUALITY: EndpointDoc[] = [
  qview({ method: "GET", path: "/api/performance/quality/release", flag: "release", summary: "Release Quality: readiness, comparison and risks for one release or the list.", inputs: ["release (release id, else 422)"], restrictions: ["Unknown or invisible release is 404."] }),
  qview({ method: "PATCH", path: "/api/performance/quality/release", cap: "quality.manage_risks", flag: "release", summary: "Acknowledge, dismiss, resolve or reopen a stored quality risk.", inputs: ["body: action = acknowledge | dismiss | resolve | reopen, id, version (integers), reason?, note?"], restrictions: [UNRESTRICTED, "version must match; invalid body is 400, unknown action 422."] }),
  qview({ method: "POST", path: "/api/performance/quality/release/evaluate", flag: "release", summary: "Evaluate the enabled quality rules over up to 50 releases: a live preview, or stored risks when persist is true.", inputs: ["body: persist? (boolean)"], restrictions: ["Without persist it is a read-only preview over what the viewer can see.", "persist=true needs quality.manage_risks (403 otherwise) and runs an audited ORGANISATION-WIDE evaluation whatever the initiator's own visibility; no audit row means no evaluation.", "A restricted initiator receives counts only, never findings or evidence, and gains no read access.", "Evidence issue keys are returned only with quality.view_evidence."] }),
  qview({ method: "GET", path: "/api/performance/quality/release/history", cap: "quality.view_evidence", flag: "release", summary: "Lifecycle history of one stored quality risk, or the risks and saved snapshots of one release.", inputs: ["id (risk id) or release (release id)", "page, pageSize"], restrictions: ["Stored risks and snapshots are for unrestricted viewers only.", "A release the viewer cannot see is 404."] }),
  qview({ method: "GET", path: "/api/performance/quality/release/rules", flag: "release", summary: "Read the quality rule definitions and thresholds.", restrictions: ["Reports whether the viewer may configure (quality.configure)."] }),
  qview({ method: "PUT", path: "/api/performance/quality/release/rules", cap: "quality.configure", flag: "release", summary: "Save quality rule thresholds and which rules are enabled.", restrictions: ["Rules stay off until switched on here.", "Each save is audited (category quality, quality.rules_config_changed) with before and after."] }),
  qview({ method: "GET", path: "/api/performance/quality/release/snapshots", flag: "release", summary: "List the saved readiness snapshots of one release, exactly as stored.", inputs: ["release (required release id)", "page, pageSize (max 100)"], restrictions: ["Unrestricted viewers only (enforced when loading).", "Release outside scope is 404."] }),
  qview({ method: "POST", path: "/api/performance/quality/release/snapshots", cap: "quality.snapshot", flag: "release", summary: "Save an immutable readiness snapshot of a release.", inputs: ["release (release id)"], restrictions: ["Needs quality.snapshot and an unrestricted viewer.", "Inputs unchanged since the last snapshot store nothing new (created: false)."] }),
];

const QUALITY_SOURCES: EndpointDoc[] = [
  qview({ method: "GET", path: "/api/performance/quality/sources", summary: "Source mappings per kind, mapping gaps, coverage with staleness, ingestion runs and the capability matrix.", restrictions: ["The names actually seen are shown to unrestricted viewers only.", "The ingestion switch state is read-only here."] }),
  qview({ method: "POST", path: "/api/performance/quality/sources/mappings", cap: "quality.configure", summary: "Add an issue-type or link mapping.", inputs: ["body: kind, value (no other fields; 422)"], restrictions: ["The write and its audit row share one transaction."] }),
  qview({ method: "DELETE", path: "/api/performance/quality/sources/mappings", cap: "quality.configure", summary: "Remove a mapping.", inputs: ["body: kind, value"], restrictions: ["Deleting a mapping never deletes evidence.", "The write and its audit row share one transaction."] }),
  qview({ method: "GET", path: "/api/performance/quality/ingest", cap: "quality.ingest", flag: "ingestion", summary: "List recent evidence-materialisation runs (at most 50), datasets and row budgets.", restrictions: ["Counters are project-wide, so they are hidden from restricted viewers."] }),
  qview({ method: "POST", path: "/api/performance/quality/ingest", cap: "quality.ingest", flag: "ingestion", summary: "Start a bounded evidence-materialisation run (or a dry run).", inputs: ["body: dataset = evidence_refs | execution_snapshots, mode = execute | dry_run, rowBudget? (1..200000, default 20000)"], restrictions: ["Unknown body fields are refused (422)."] }),
  qview({ method: "PATCH", path: "/api/performance/quality/ingest", cap: "quality.ingest", flag: "ingestion", summary: "Pause, stop or resume a materialisation run.", inputs: ["body: id, action = pause | stop | resume"], restrictions: ["Only a running run can be paused or stopped, otherwise 409."] }),
];

export const DELIVERY_QUALITY_AREAS: ApiArea[] = [
  { id: "delivery-metrics", label: "Delivery: overview, DORA, PR flow, CI/CD", blurb: "Aggregates need delivery.view; the drilldowns that show individual PRs, runs and deployments need delivery.view_evidence.", endpoints: DELIVERY_METRICS },
  { id: "delivery-reliability", label: "Delivery: reliability", blurb: "Flow bottlenecks and stored delivery risks. Stored risks are visible and changeable only to viewers who can see everyone.", endpoints: DELIVERY_RELIABILITY },
  { id: "delivery-sources", label: "Delivery: sources & ingestion", blurb: "Repository-to-squad mappings, production environment names and the manual ingestion run (delivery.configure / delivery.ingest, admin by default).", endpoints: DELIVERY_SOURCES },
  { id: "quality-metrics", label: "Quality: overview & test coverage", blurb: "Coverage and defect aggregates within the viewer's scope; evidence rows need quality.view_evidence.", endpoints: QUALITY_METRICS },
  { id: "quality-defects", label: "Quality: defect intelligence", blurb: "Defect trends, aging, reopen and escapes; classification needs quality.classify.", endpoints: DEFECTS },
  { id: "quality-release", label: "Quality: release quality", blurb: "Release readiness, stored risks, rules and snapshots. Stored records are for unrestricted viewers only.", endpoints: RELEASE_QUALITY },
  { id: "quality-sources", label: "Quality: sources & ingestion", blurb: "Issue-type and link mappings (quality.configure) and the evidence-materialisation run (quality.ingest), admin by default.", endpoints: QUALITY_SOURCES },
];
