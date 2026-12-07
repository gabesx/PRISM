import { Prisma } from "@prisma/client";
import type { User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { can, qualityEnabled } from "../access";
import { loadQualityCoverage } from "../coverage";
import { summarizeDefects } from "../defects/engine";
import { loadDefects, loadStatusCategories } from "../defects/load";
import { loadMappings } from "../mappings";
import { issueScopeSql, qualityScope, type QualityScope } from "../scope";
import { analyse } from "../testcoverage/engine";
import { loadCoverageInput, loadOptions } from "../testcoverage/load";
import type { CoverageFilters } from "../testcoverage/params";
import { automationPart, defectsPart, regressionPart, reportsPart, requirementsPart } from "./compose";
import { freshnessRows } from "./freshness";
import { buildSetup, type SetupFacts } from "./setup";
import type { Overview, Sect } from "./types";

// Server side of the Quality Overview. It composes the committed Test Coverage and Defect Intelligence loaders and engines; each part is isolated so
// one failure becomes `{ status: "error" }` for that part while the others still render. Visibility is the loaders' own (assignee scope in SQL).

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** Facts for the setup checklist, all computed over the issues the viewer may see. */
export async function loadSetupFacts(scope: QualityScope, ingestionEnabled: boolean): Promise<SetupFacts> {
  const mappings = await loadMappings();
  const srcVisible = scope.jira.allowed === null ? Prisma.sql`TRUE` : Prisma.sql`src.assignee_id = ANY(${scope.jira.allowed}::int[])`;
  const defectTypes = mappings.defect_type.map((x) => x.trim().toLowerCase());
  const [refs, hist, reports, defects] = await Promise.all([
    prisma.$queryRaw<Array<{ e: boolean }>>(Prisma.sql`
      SELECT EXISTS (SELECT 1 FROM quality_evidence_refs r JOIN jira_issues ji ON ji.issue_key = r.subject_key LEFT JOIN jira_issues src ON src.issue_key = r.source_key
                     WHERE ji.deleted_at IS NULL AND ${issueScopeSql(scope)} AND ${srcVisible}) e`),
    prisma.$queryRaw<Array<{ status: string; n: bigint }>>(Prisma.sql`
      SELECT c.status, count(*) n FROM jira_issue_history_coverage c
      JOIN jira_issue_identity ident ON ident.jira_issue_id = c.jira_issue_id JOIN jira_issues ji ON ji.issue_key = ident.issue_key
      WHERE ji.deleted_at IS NULL AND ${issueScopeSql(scope)} GROUP BY c.status`),
    scope.reportsVisible
      ? prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) n FROM test_reports WHERE jsonb_typeof(report->'progress'->'points') = 'array' AND jsonb_array_length(report->'progress'->'points') > 0`
      : Promise.resolve([{ n: BigInt(0) }]),
    defectTypes.length === 0
      ? Promise.resolve([{ total: BigInt(0), classified: BigInt(0) }])
      : prisma.$queryRaw<Array<{ total: bigint; classified: bigint }>>(Prisma.sql`
          SELECT count(*) total, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM quality_defect_classifications c WHERE c.defect_key = ji.issue_key AND c.superseded_at IS NULL)) classified
          FROM jira_issues ji JOIN jira_issue_types it ON it.id = ji.issue_type_id
          WHERE ji.deleted_at IS NULL AND lower(btrim(it.name)) = ANY(${defectTypes}::text[]) AND ${issueScopeSql(scope)}`),
  ]);
  const h = (s: string) => Number(hist.find((r) => r.status === s)?.n ?? 0);
  return {
    mappings, refsExist: refs[0]?.e === true,
    history: { complete: h("complete"), partial: h("partial"), unavailable: h("unavailable") },
    reports: { visible: scope.reportsVisible, withProgress: Number(reports[0]?.n ?? 0) },
    defects: { total: Number(defects[0]?.total ?? 0), classified: Number(defects[0]?.classified ?? 0) },
    ingestionEnabled,
  };
}

export type OverviewResult = { notFound: true } | { notFound: false; overview: Overview };

/** `f` is already parsed (period required, basis created). A project, squad or release outside the viewer's visible options is `notFound`. */
export async function loadOverview(g: { user: User; scope: QualityScope }, f: CoverageFilters, now: Date, scopeOf: (filters: { project: string | null; squad: string | null }) => Promise<QualityScope> = (x) => qualityScope(g.user, x)): Promise<OverviewResult> {
  const period = f.period as { from: Date; to: Date };
  const options = await loadOptions(g.scope, f.project);
  if ((f.project && !options.projects.includes(f.project)) || (f.squad && !options.squads.includes(f.squad)) || (f.release !== null && !options.releases.some((r) => r.versionId === f.release))) return { notFound: true };
  const scope = await scopeOf({ project: f.project, squad: f.squad });
  const evidence = can(g.user, "quality.view_evidence");
  const releaseRow = f.release === null ? null : options.releases.find((r) => r.versionId === f.release) ?? null;

  const mappingsP = loadMappings();
  const coverageP = loadCoverageInput(scope, f, evidence, now).then((l) => ({ summary: analyse(l.input).summary, release: l.release }));
  const defectsP = (async () => {
    const mappings = await mappingsP;
    const categories = await loadStatusCategories();
    const loaded = await loadDefects(g.scope, mappings, { project: f.project, squad: f.squad, release: f.release }, categories);
    const summary = summarizeDefects({ defects: loaded.defects, releases: loaded.releases, categories: loaded.categories, mappings, range: period, asOf: now, truncated: loaded.truncated, hiddenEvidence: loaded.hiddenEvidence });
    return { summary, hidden: loaded.hiddenEvidence };
  })();
  const pk = f.project ?? releaseRow?.projectKey ?? null;
  const freshP = loadQualityCoverage(pk ? ["global", `project:${pk}`] : ["global"]);
  const ingestion = await qualityEnabled("ingestion");

  const [cov, def, fresh, setup] = await Promise.allSettled([coverageP, defectsP, freshP, loadSetupFacts(g.scope, ingestion)]);
  const err = (label: string, r: PromiseRejectedResult) => { console.error(`quality overview: ${label} failed:`, r.reason); return { status: "error", message: `Could not load ${label}.` } as const; };
  const fromCov = <T extends object>(label: string, pick: (s: Awaited<typeof coverageP>["summary"]) => T): Sect<T> => (cov.status === "fulfilled" ? (() => { try { return { status: "ok", ...pick(cov.value.summary) } as Sect<T>; } catch (e) { return err(label, { status: "rejected", reason: e }); } })() : err(label, cov));

  return {
    notFound: false,
    overview: {
      range: { from: ymd(period.from), to: ymd(new Date(period.to.getTime() - 86_400_000)) }, asOf: now.toISOString(), restricted: g.scope.restricted,
      hiddenEvidence: (cov.status === "fulfilled" && cov.value.summary.requirements.hiddenEvidence) || (def.status === "fulfilled" && def.value.hidden),
      requirements: fromCov("requirement coverage", requirementsPart),
      reports: fromCov("test execution coverage from reports", reportsPart),
      regression: fromCov("regression pass rate", regressionPart),
      automation: fromCov("automation coverage", automationPart),
      defects: def.status === "fulfilled" ? { status: "ok", ...defectsPart(def.value.summary, g.scope.restricted ? (g.scope.jira.allowed?.length ? "visible" : "none") : "organisation") } : err("defect figures", def),
      freshness: fresh.status === "fulfilled" ? { status: "ok", rows: freshnessRows(pk ? fresh.value.get(`project:${pk}`) : undefined, fresh.value.get("global"), g.scope.restricted, now) } : err("data freshness", fresh),
      setup: setup.status === "fulfilled" ? { status: "ok", items: buildSetup(setup.value) } : err("the setup checklist", setup),
      options, release: releaseRow ? { id: releaseRow.versionId, name: releaseRow.name } : null,
      capabilities: { evidence, configure: can(g.user, "quality.configure") },
    },
  };
}
