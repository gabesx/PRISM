// Shared fixture for the 5D real-database tests (flow.db.test.ts, rules.db.test.ts). Not imported by application code.
// Everything is named "p5d/..." so cleanup is exact. The caller must have checked that DATABASE_URL points at localhost.

export const BASE = new Date("2026-10-01T00:00:00.000Z");
export const at = (days: number, hours = 0) => new Date(BASE.getTime() + days * 86_400_000 + hours * 3_600_000);
export const RANGE = { from: BASE, to: new Date("2026-11-01T00:00:00.000Z") };

export async function cleanDb() {
  const { prisma } = await import("@/lib/db");
  await prisma.$executeRawUnsafe(`delete from risk_records where scope_name like 'p5d/%'`);
  await prisma.$executeRawUnsafe(`delete from audit_logs where resource_type = 'delivery_rules_config' or (resource_type = 'risk_record' and resource_id not in (select id::text from risk_records))`);
  await prisma.$executeRawUnsafe(`delete from delivery_incidents where source like 'p5d-%'`);
  await prisma.$executeRawUnsafe(`delete from delivery_source_coverage where scope_key like 'source:p5d%'`);
  await prisma.$executeRawUnsafe(`delete from scm_repositories where full_name like 'p5d/%'`); // cascades to every delivery_* row of the repository
  await prisma.$executeRawUnsafe(`delete from settings where key in ('delivery.environments.config', 'delivery.rules.config')`);
  await prisma.$executeRawUnsafe(`delete from users where email like 'p5d-%@test.local'`);
}

export async function seed(opts: { incidentCoverage?: boolean } = {}) {
  const { prisma } = await import("@/lib/db");
  const { setSetting } = await import("@/lib/settings");
  await setSetting("delivery.environments.config", { production: ["production"], nonProduction: ["staging"] });
  const repo = (name: string) => prisma.scmRepository.create({ data: { provider: "github", externalId: `p5d-${name}`, orgPath: "p5d", fullName: `p5d/${name}`, defaultBranch: "main" } });
  const [A, B] = [await repo("alpha"), await repo("beta")];
  for (const r of [A, B]) {
    for (const dataset of ["pull_requests", "pipelines", "deployments"]) await prisma.deliverySourceCoverage.create({ data: { scopeKey: `repo:${r.id}`, dataset, status: "complete", coveredFrom: at(-30), coveredTo: at(31), lastSuccessAt: at(31), lastAttemptAt: at(31), itemCount: 5 } });
  }
  if (opts.incidentCoverage !== false) await prisma.deliverySourceCoverage.create({ data: { scopeKey: "source:p5d-pd", dataset: "incidents", status: "complete", coveredFrom: at(-30), coveredTo: at(31), lastSuccessAt: at(31), lastAttemptAt: at(31), itemCount: 3 } });

  const pr = async (repositoryId: number, number: number, o: { created: Date; merged?: Date; state: string; head: string; merge?: string; author?: string; draft?: boolean }) =>
    prisma.deliveryPullRequest.create({ data: { repositoryId, number, externalId: `p5d-${repositoryId}-${number}`, title: `PR ${number}`, authorHandle: o.author ?? "alice", state: o.state, isDraft: o.draft ?? false, headSha: o.head, mergeCommitSha: o.merge ?? null, createdAtSrc: o.created, mergedAt: o.merged ?? null, sourceUpdatedAt: o.created } });
  const ev = (pullRequestId: number, kind: string, externalId: string, actor: string, occurredAt: Date, reviewState: string | null = null) => prisma.deliveryPrEvent.create({ data: { pullRequestId, kind, externalId, actorHandle: actor, reviewState, occurredAt } });
  const dep = async (repositoryId: number, externalId: string, env: string, created: Date, sha: string, shas: string[], statuses: [string, Date][]) => {
    const d = await prisma.deliveryDeployment.create({ data: { repositoryId, provider: "github", externalId, environmentRaw: env, sha, createdAtSrc: created } });
    for (const s of shas) await prisma.deliveryDeploymentCommit.create({ data: { deploymentId: d.id, sha: s, evidence: "direct_sha" } });
    for (const [i, [state, occurredAt]] of statuses.entries()) await prisma.deliveryDeploymentStatus.create({ data: { deploymentId: d.id, externalId: `${externalId}-s${i}`, state, occurredAt } });
    return d;
  };
  const commit = async (repositoryId: number, pullRequestId: number, sha: string) => {
    const c = await prisma.deliveryCommit.create({ data: { repositoryId, sha, committedAt: BASE } });
    await prisma.deliveryPrCommit.create({ data: { pullRequestId, commitId: c.id } });
  };

  // alpha: a1 fully linked, a2 merged with nothing downstream, a3 open
  const a1 = await pr(A.id, 1, { created: at(1), merged: at(1, 10), state: "merged", head: "a1h", merge: "a1m" });
  await ev(a1.id, "opened", "o", "alice", at(1)); await ev(a1.id, "review_submitted", "r1", "bob", at(1, 4), "approved");
  await commit(A.id, a1.id, "a1c1"); await commit(A.id, a1.id, "a1c2");
  await prisma.deliveryIssueLink.create({ data: { pullRequestId: a1.id, issueKey: "ABC-1", evidence: "explicit", jiraKnown: true } });
  await prisma.deliveryPipelineRun.create({ data: { repositoryId: A.id, externalId: "run1", runAttempt: 1, workflowName: "ci", branch: "main", headSha: "a1m", status: "completed", conclusion: "success", createdAtSrc: at(1, 10), startedAt: at(1, 10), completedAt: at(1, 11) } });
  const d1 = await dep(A.id, "d1", "production", at(1, 30), "a1m", ["a1m", "a1c1"], [["pending", at(1, 30)], ["success", at(1, 31)]]);
  const a2 = await pr(A.id, 2, { created: at(2), merged: at(2, 5), state: "merged", head: "a2h", merge: "a2m" });
  await ev(a2.id, "opened", "o", "alice", at(2));
  await prisma.deliveryIssueLink.create({ data: { pullRequestId: a2.id, issueKey: "ZZ-1", evidence: "title", jiraKnown: false } });
  await pr(A.id, 3, { created: at(3), state: "open", head: "a3h" });
  await dep(A.id, "d2", "staging", at(2, 10), "a2m", ["a2m"], [["success", at(2, 11)]]);
  await dep(A.id, "d3", "weird-env", at(2, 12), "a2m", ["a2m"], [["success", at(2, 13)]]);
  const d4 = await dep(A.id, "d4", "production", at(5), "zzz", ["zzz"], [["failure", at(5, 1)]]);
  const i1 = await prisma.deliveryIncident.create({ data: { source: "p5d-pd", externalId: "I1", repositoryId: A.id, title: "alpha outage", status: "resolved", openedAt: at(1, 40), resolvedAt: at(1, 46) } });
  await prisma.deliveryIncidentDeployment.create({ data: { incidentId: i1.id, deploymentId: d1.id, evidence: "explicit_link", qualifying: true } });
  const i4 = await prisma.deliveryIncident.create({ data: { source: "p5d-pd", externalId: "I4", repositoryId: A.id, title: "open one", status: "open", openedAt: at(6) } });
  await prisma.deliveryIncidentDeployment.create({ data: { incidentId: i4.id, deploymentId: d4.id, evidence: "time_window_candidate", qualifying: false } });

  // beta (hidden from restricted viewers): one merged PR, deployment and incident, plus an unattributed incident
  const b1 = await pr(B.id, 1, { created: at(1), merged: at(1, 9), state: "merged", head: "b1h", merge: "b1m", author: "carol" });
  await ev(b1.id, "opened", "o", "carol", at(1)); await ev(b1.id, "review_submitted", "r1", "dan", at(1, 2), "approved");
  const bd = await dep(B.id, "bd1", "production", at(1, 20), "b1m", ["b1m"], [["success", at(1, 21)]]);
  const i2 = await prisma.deliveryIncident.create({ data: { source: "p5d-pd", externalId: "I2", repositoryId: B.id, title: "beta outage", status: "resolved", openedAt: at(2), resolvedAt: at(2, 3) } });
  await prisma.deliveryIncidentDeployment.create({ data: { incidentId: i2.id, deploymentId: bd.id, evidence: "explicit_link", qualifying: true } });
  await prisma.deliveryIncident.create({ data: { source: "p5d-pd", externalId: "I3", title: "unattributed", status: "open", openedAt: at(3) } });
  return { A, B, ids: { a1: a1.id, a2: a2.id, d1: d1.id, i1: i1.id } };
}
