import { notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { isAtlassianSiteUrl } from "@/lib/performance/atlassianUrl";
import { canUseTestReports } from "@/lib/performance/testReportAccess";
import { DEFAULT_PARAMS, parseListParams, toSearchParams } from "@/lib/performance/testReportListParams";
import { queryReports } from "@/lib/performance/testReportQuery";
import { readChecklist } from "@/lib/performance/testReportRelease";
import { readReport } from "@/lib/performance/testReportSections";
import {
  DEFAULT_EFFORT,
  DEFAULT_TEST_TYPES,
  normalizeEffort,
  normalizeTestTypes,
} from "@/lib/performance/testReportTestingPerformed";
import { getSetting } from "@/lib/settings";
import TestReportCompletionView, { type ReportDocument } from "@/components/performance/TestReportCompletionView";
import TestReportList from "@/components/performance/TestReportList";

export const dynamic = "force-dynamic";

const PATH = "/qa/test-report-completion";

const toItems = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

type Row = NonNullable<Awaited<ReturnType<typeof prisma.testReport.findUnique>>>;

function toDocument(report: Row): ReportDocument {
  const testTypes = normalizeTestTypes(report.testTypes);
  const effort = normalizeEffort(report.effort);
  return {
    id: report.id,
    projectKey: report.projectKey,
    release: report.release,
    year: report.year,
    squad: report.squad,
    sourceUrl: report.sourceUrl ?? "",
    inScope: toItems(report.inScope),
    outOfScope: toItems(report.outOfScope),
    testTypes: testTypes?.length ? testTypes : DEFAULT_TEST_TYPES,
    effort: effort?.length ? effort : DEFAULT_EFFORT,
    effortNote: report.effortNote ?? "",
    report: readReport(report.report),
    releasedOn: report.releasedOn ? report.releasedOn.toISOString().slice(0, 10) : "",
    releaseChecklist: readChecklist(report.releaseChecklist),
    updatedAt: report.updatedAt.toISOString(),
  };
}

export default async function TestReportCompletionPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!canUseTestReports(user)) notFound();

  const query = await searchParams;
  const params = parseListParams(query);
  const id = typeof query.id === "string" ? query.id : undefined;

  if (id === undefined) {
    return <TestReportList params={params} result={await queryReports(params)} />;
  }

  // One report: `?id=new` starts a document, `?id=7` opens it. The list's own filters stay in the address so Back returns to them.
  let initialDocument: ReportDocument | null = null;
  if (id !== "new") {
    const numeric = Number(id);
    if (!Number.isSafeInteger(numeric) || numeric < 1) notFound();
    const found = await prisma.testReport.findUnique({ where: { id: numeric } });
    if (!found) notFound();
    initialDocument = toDocument(found);
  }

  const [squadRows, site] = await Promise.all([
    prisma.squadRosterMember.findMany({ where: { squad: { not: null } }, select: { squad: true }, distinct: ["squad"], orderBy: { squad: "asc" } }),
    getSetting<string>("jira.url"),
  ]);
  const siteUrl = String(site ?? "").trim().replace(/\/+$/, "");
  const href = (sp: URLSearchParams) => {
    const qs = sp.toString();
    return qs ? `${PATH}?${qs}` : PATH;
  };
  const withId = (extra: Record<string, string>) => {
    const sp = toSearchParams(params);
    for (const [key, value] of Object.entries(extra)) sp.set(key, value);
    return href(sp);
  };
  const projectList = href(toSearchParams({ ...DEFAULT_PARAMS, projects: initialDocument?.projectKey ? [initialDocument.projectKey] : [] }));
  const mode = id === "new" || query.edit === "1" ? "edit" : "view";

  return (
    <TestReportCompletionView
      key={`${id}:${mode}`}
      mode={mode}
      initialDocument={initialDocument}
      hrefs={{
        list: href(toSearchParams(params)),
        project: projectList,
        view: initialDocument ? withId({ id: String(initialDocument.id) }) : "",
        edit: initialDocument ? withId({ id: String(initialDocument.id), edit: "1" }) : "",
      }}
      squadOptions={squadRows.map((row) => row.squad?.trim() ?? "").filter(Boolean)}
      jiraBaseUrl={isAtlassianSiteUrl(siteUrl) ? new URL(siteUrl).origin : null}
      defaultTestingPerformed={{ testTypes: DEFAULT_TEST_TYPES, effort: DEFAULT_EFFORT, effortNote: "" }}
    />
  );
}
