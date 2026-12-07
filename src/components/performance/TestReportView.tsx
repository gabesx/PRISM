"use client";

import {
  Bug,
  CalendarCheck,
  Calendar,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Download,
  Ellipsis,
  Eye,
  FileSignature,
  FolderOpen,
  Info,
  Layers,
  Lightbulb,
  Package,
  Pencil,
  Recycle,
  ShieldAlert,
  Shuffle,
  Target,
  TriangleAlert,
  Users,
  Briefcase,
  ChartColumn,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import LineChart from "@/components/performance/LineChart";
import type { ReportDocument } from "@/components/performance/TestReportCompletionView";
import DeleteReportDialog from "@/components/performance/report/DeleteReportDialog";
import IssuesDialog, { type IssueQuery } from "@/components/performance/report/IssuesDialog";
import { JiraKey } from "@/components/performance/report/JiraKey";
import ReleaseCard from "@/components/performance/report/ReleaseCard";
import { RESULT_STYLE } from "@/components/performance/report/OtherSections";
import { StatusPill } from "@/components/performance/report/StatusPill";
import { csvUrl, pdfUrl, useDownload } from "@/components/performance/report/useDownload";
import { usePopover } from "@/components/performance/report/usePopover";
import { formatDateTime, formatYmd } from "@/lib/performance/formatDates";
import { NO_SEVERITY, type IssueMetric } from "@/lib/performance/testReportDefects";
import type { DefectData } from "@/lib/performance/testReportDefectsLoad";
import { openRisks } from "@/lib/performance/testReportSections";
import { effortTotals } from "@/lib/performance/testReportTestingPerformed";

const TIME_ZONE = "Asia/Jakarta";
const CARD = "rounded-2xl border border-slate-200/70 bg-white shadow-sm";
const BTN =
  "inline-flex h-10 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-500 disabled:opacity-50";
const MENU_ITEM = "block w-full px-4 py-2 text-left text-sm text-slate-700 hover:bg-slate-50";
const TH = "px-3 py-2.5 text-left text-[13px] font-semibold text-slate-800";
const TD = "px-3 py-2.5 text-[13px] text-slate-800";

const SECTIONS: { id: string; title: string; Icon: LucideIcon }[] = [
  { id: "scope", title: "Scope", Icon: Target },
  { id: "testing-performed", title: "Testing Performed", Icon: Layers },
  { id: "deviations", title: "Deviations from Planned Testing", Icon: Shuffle },
  { id: "evaluation", title: "Test Completion Evaluation", Icon: ClipboardCheck },
  { id: "blockers", title: "Factors that Blocked Progress", Icon: TriangleAlert },
  { id: "measures", title: "Test Measures & Progress", Icon: ChartColumn },
  { id: "defects", title: "Defect Trend & Analysis", Icon: Bug },
  { id: "risks", title: "Risk Trend & Residual Risks", Icon: ShieldAlert },
  { id: "deliverables", title: "Test Deliverables", Icon: Package },
  { id: "assets", title: "Reusable Test Assets", Icon: Recycle },
  { id: "lessons", title: "Lessons Learned", Icon: Lightbulb },
  { id: "signoff", title: "Sign-off & Approvals", Icon: FileSignature },
];

const TEST_STATUS_COLOR: Record<string, string> = { Completed: "text-emerald-700", "In Progress": "text-blue-700", Blocked: "text-red-700", "Not Started": "text-slate-500" };
const DECISION_STYLE: Record<string, string> = {
  Approved: "bg-emerald-50 text-emerald-700",
  "Approved with conditions": "bg-amber-50 text-amber-800",
  Rejected: "bg-red-50 text-red-700",
  Pending: "bg-slate-100 text-slate-600",
};

function Section({ id, index, meta, children }: { id: string; index: number; meta?: ReactNode; children: ReactNode }) {
  const { title, Icon } = SECTIONS[index];
  return (
    <section id={id} aria-labelledby={`${id}-title`} className={`${CARD} scroll-mt-4 px-7 py-6`}>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-b border-slate-200 pb-3">
        <h2 id={`${id}-title`} className="flex items-center gap-3 text-xl font-semibold text-slate-950">
          <Icon aria-hidden className="h-6 w-6 shrink-0 text-slate-700" strokeWidth={1.6} />
          {index + 1}. {title}
        </h2>
        {meta && <div className="flex items-center gap-2 text-xs text-slate-500">{meta}</div>}
      </div>
      <div className="mt-5 space-y-5">{children}</div>
    </section>
  );
}

const Nothing = ({ children = "Nothing recorded." }: { children?: ReactNode }) => <p className="text-sm italic text-slate-500">{children}</p>;

function Bullets({ items }: { items: string[] }) {
  if (items.length === 0) return <Nothing />;
  return (
    <ul className="list-disc space-y-1.5 pl-5 text-[15px] leading-relaxed text-slate-800 marker:text-slate-500">
      {items.map((item, i) => (
        <li key={i} className="break-words">
          {item}
        </li>
      ))}
    </ul>
  );
}

const Prose = ({ text }: { text: string }) => (text ? <p className="whitespace-pre-line break-words text-[15px] leading-relaxed text-slate-800">{text}</p> : <Nothing />);

function DataTable({ head, rows, total, className = "", compact = false }: { head: { label: string; right?: boolean }[]; rows: ReactNode[][]; total?: ReactNode[]; className?: string; compact?: boolean }) {
  return (
    <div className={`overflow-x-auto rounded-lg border border-slate-200 ${className}`}>
      <table className={`w-full border-collapse ${compact ? "" : "min-w-[420px]"}`}>
        <thead className="bg-slate-50">
          <tr>
            {head.map((h) => (
              <th key={h.label} scope="col" className={`${TH} ${h.right ? "text-right" : ""} border-b border-slate-200`}>
                {h.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((cells, i) => (
            <tr key={i} className="align-top">
              {cells.map((cell, j) => (
                <td key={j} className={`${TD} ${head[j]?.right ? "text-right tabular-nums" : ""}`}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {total && (
          <tfoot>
            <tr className="bg-[#2D4A73] text-white">
              {total.map((cell, j) => (
                <td key={j} className={`px-3 py-2.5 text-[13px] font-semibold ${head[j]?.right ? "text-right tabular-nums" : ""}`}>
                  {cell}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/50 px-4 py-3">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="mt-0.5 text-2xl font-bold tabular-nums text-slate-950">{value}</div>
      {hint && <div className="text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

/** A number that opens the list of issues behind it, when there are any. */
function CountLink({ n, label, onOpen, onDark = false }: { n: number; label: string; onOpen: () => void; onDark?: boolean }) {
  if (n === 0) return <span className={onDark ? "" : "text-slate-500"}>0</span>;
  return (
    <button
      type="button"
      onClick={onOpen}
      title={`Show the ${n} ${n === 1 ? "issue" : "issues"}`}
      aria-label={`${n}: ${label}. Show the issues`}
      className={`tabular-nums underline decoration-dotted underline-offset-4 hover:decoration-solid focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 ${onDark ? "decoration-white/60" : "decoration-slate-400"}`}
    >
      {n}
    </button>
  );
}

export type DefectState = { kind: "loading" } | { kind: "none" } | { kind: "error"; message: string } | { kind: "ready"; data: DefectData; at: Date };

/** Loads the Jira counts for the report's saved scope. They are live, never saved with the report. */
function useDefects(doc: ReportDocument): DefectState {
  const { epics, types, start, end } = doc.report.defects;
  const hasScope = epics.length > 0 || /^[A-Z][A-Z0-9_]{1,19}$/.test(doc.projectKey);
  const [state, setState] = useState<DefectState>(hasScope ? { kind: "loading" } : { kind: "none" });
  useEffect(() => {
    if (!hasScope) return;
    let cancelled = false;
    const query = new URLSearchParams({ types });
    if (epics.length > 0) query.set("epics", epics.map((e) => e.key).join(","));
    else query.set("project_key", doc.projectKey);
    if (start) query.set("start", start);
    if (end) query.set("end", end);
    fetch(`/api/qa/test-report-completion/defect-trend?${query}`)
      .then(async (res) => ({ res, json: await res.json() }))
      .then(({ res, json }) => {
        if (cancelled) return;
        setState(res.ok && json.success ? { kind: "ready", data: json as DefectData, at: new Date() } : { kind: "error", message: json.message ?? "Failed to load." });
      })
      .catch(() => !cancelled && setState({ kind: "error", message: "Network error. Please try again." }));
    return () => {
      cancelled = true;
    };
  }, [hasScope, epics, types, start, end, doc.projectKey]);
  return state;
}

type ViewProps = {
  doc: ReportDocument;
  status: string;
  hrefs: { list: string; project: string; edit: string };
  jiraBaseUrl: string | null;
};

/** The read-only report. Loads the live Jira counts for the saved scope when it opens. */
export default function TestReportView(props: ViewProps) {
  const defects = useDefects(props.doc);
  return <TestReportViewContent {...props} defects={defects} />;
}

/** The display of the read-only report, given the Jira counts (split out so it can be rendered without a browser). */
export function TestReportViewContent({ doc, status, hrefs, jiraBaseUrl, defects }: ViewProps & { defects: DefectState }) {
  const { report } = doc;
  const download = useDownload();
  const [downloadOpen, setDownloadOpen, downloadRef] = usePopover();
  const [moreOpen, setMoreOpen, moreRef] = usePopover();
  const [copied, setCopied] = useState(false);
  const [active, setActive] = useState(SECTIONS[0].id);
  const [issues, setIssues] = useState<IssueQuery | null>(null);
  const [deleting, setDeleting] = useState(false);
  const router = useRouter();
  const openIssues = (metric: IssueMetric, scope: { name: string; epic?: string; severity?: string }) =>
    setIssues({ title: scope.name, metric, epic: scope.epic, severity: scope.severity });
  const updated = formatDateTime(doc.updatedAt, TIME_ZONE);
  const title = doc.projectKey ? `${doc.projectKey}: ${doc.release}` : doc.release;

  // Highlight the contents entry of the section being read.
  useEffect(() => {
    const els = SECTIONS.map((s) => document.getElementById(s.id)).filter((el): el is HTMLElement => el !== null);
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { rootMargin: "-8% 0px -70% 0px" }
    );
    els.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  const info: { label: string; value: string; Icon: LucideIcon }[] = [
    { label: "Project", value: doc.projectKey || "—", Icon: Briefcase },
    { label: "Release", value: doc.release || "—", Icon: FolderOpen },
    { label: "Squad", value: doc.squad || "—", Icon: Users },
    { label: "Year", value: doc.year === null ? "—" : String(doc.year), Icon: Calendar },
    { label: "Report Date", value: formatYmd(report.reportDate) || "—", Icon: CalendarCheck },
  ];

  const totals = effortTotals(doc.effort);
  const points = report.progress.points;
  const lastPoint = points[points.length - 1];
  const pctOfPlan = lastPoint && lastPoint.planned > 0 ? Math.round((lastPoint.run / lastPoint.planned) * 1000) / 10 : null;
  const sourceLink = doc.sourceUrl.startsWith("https://") ? doc.sourceUrl : null; // only ever link a secure address
  const epicScope = report.defects.epics;

  return (
    <div className="mx-auto max-w-[1560px] space-y-5 px-4 py-4">
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 text-sm text-slate-500">
        <span>Quality Assurance</span>
        <ChevronRight aria-hidden className="h-3.5 w-3.5" />
        <Link href={hrefs.list} className="hover:text-slate-900 hover:underline">
          Test Completion Reports
        </Link>
        {doc.projectKey && (
          <>
            <ChevronRight aria-hidden className="h-3.5 w-3.5" />
            <Link href={hrefs.project} className="hover:text-slate-900 hover:underline">
              {doc.projectKey}
            </Link>
          </>
        )}
        <ChevronRight aria-hidden className="h-3.5 w-3.5" />
        <span aria-current="page" className="font-medium text-slate-800">
          {doc.release}
        </span>
      </nav>

      <header className={`${CARD} px-7 py-6`}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm text-slate-500">Test Completion Report</p>
            <h1 className="mt-1 break-words text-[2rem] font-bold leading-tight tracking-tight text-slate-950">{title}</h1>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <StatusPill status={status} large />
              <span className="text-sm text-slate-500">Last updated: {updated}</span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Link href={hrefs.edit} className={BTN}>
              <Pencil aria-hidden className="h-4 w-4" />
              Edit
            </Link>
            <a href={`${pdfUrl(doc.id)}&inline=1`} target="_blank" rel="noopener noreferrer" className={BTN}>
              <Eye aria-hidden className="h-4 w-4" />
              Preview PDF
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
            <div ref={downloadRef} className="relative">
              <button type="button" className={BTN} aria-haspopup="menu" aria-expanded={downloadOpen} disabled={download.busy} onClick={() => setDownloadOpen((v) => !v)}>
                <Download aria-hidden className="h-4 w-4" />
                {download.busy ? "Preparing…" : "Download"}
                <ChevronDown aria-hidden className="h-4 w-4" />
              </button>
              {downloadOpen && (
                <div role="menu" className="absolute right-0 z-20 mt-2 w-44 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
                  <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => { setDownloadOpen(false); void download.run(pdfUrl(doc.id), `test-completion-report-${doc.id}.pdf`); }}>
                    PDF
                  </button>
                  <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => { setDownloadOpen(false); void download.run(csvUrl(doc.id), `test-completion-report-${doc.id}.csv`); }}>
                    CSV
                  </button>
                </div>
              )}
            </div>
            <div ref={moreRef} className="relative">
              <button type="button" className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-slate-700 hover:bg-slate-100" aria-label="More actions" aria-haspopup="menu" aria-expanded={moreOpen} onClick={() => setMoreOpen((v) => !v)}>
                <Ellipsis aria-hidden className="h-5 w-5 rotate-90" />
              </button>
              {moreOpen && (
                <div role="menu" className="absolute right-0 z-20 mt-2 w-56 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
                  <button
                    type="button"
                    role="menuitem"
                    className={MENU_ITEM}
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(window.location.origin + `/qa/test-report-completion?id=${doc.id}`);
                        setCopied(true);
                        window.setTimeout(() => setCopied(false), 1500);
                      } catch {
                        // clipboard not allowed here; nothing to do
                      }
                      setMoreOpen(false);
                    }}
                  >
                    {copied ? "Link copied" : "Copy link"}
                  </button>
                  {doc.projectKey && (
                    <Link role="menuitem" href={hrefs.project} className={MENU_ITEM} onClick={() => setMoreOpen(false)}>
                      All reports in {doc.projectKey}
                    </Link>
                  )}
                  <div role="separator" className="my-1 border-t border-slate-100" />
                  <button
                    type="button"
                    role="menuitem"
                    className="block w-full px-4 py-2 text-left text-sm font-medium text-red-600 hover:bg-red-50"
                    onClick={() => {
                      setMoreOpen(false);
                      setDeleting(true);
                    }}
                  >
                    Delete report…
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
        {(download.error || download.notice) && (
          <p
            role={download.error ? "alert" : "status"}
            className={`mt-4 flex items-start justify-between gap-3 rounded-xl border px-4 py-2.5 text-sm ${download.error ? "border-red-200 bg-red-50 text-red-800" : "border-amber-200 bg-amber-50 text-amber-800"}`}
          >
            <span>{download.error ?? `Downloaded, with a note: ${download.notice}`}</span>
            <button type="button" className="underline" onClick={download.clear}>
              Dismiss
            </button>
          </p>
        )}
      </header>

      <dl className={`${CARD} grid divide-slate-200 sm:grid-cols-2 sm:divide-x-0 lg:grid-cols-5 lg:divide-x`}>
        {info.map(({ label, value, Icon }) => (
          <div key={label} className="flex min-w-0 items-center gap-4 px-6 py-5">
            <Icon aria-hidden className="h-7 w-7 shrink-0 text-slate-600" strokeWidth={1.5} />
            <div className="min-w-0">
              <dt className="text-sm text-slate-500">{label}</dt>
              <dd className="mt-0.5 break-words text-lg font-medium leading-snug text-slate-950">{value}</dd>
            </div>
          </div>
        ))}
      </dl>

      <ReleaseCard reportId={doc.id} initialReleasedOn={doc.releasedOn} initialChecklist={doc.releaseChecklist} />

      <div className="grid items-start gap-5 lg:grid-cols-[17.5rem_minmax(0,1fr)]">
        <nav aria-label="Report contents" className={`${CARD} hidden p-5 lg:sticky lg:top-4 lg:block`}>
          <h2 className="mb-3 text-base font-semibold text-slate-950">Report Contents</h2>
          <ol className="space-y-0.5">
            {SECTIONS.map((s, i) => (
              <li key={s.id}>
                <a
                  href={`#${s.id}`}
                  aria-current={active === s.id ? "location" : undefined}
                  className={`flex gap-3 rounded-lg px-3 py-2 text-[15px] leading-snug ${active === s.id ? "border-l-4 border-blue-500 bg-blue-50 font-medium text-slate-950" : "text-slate-800 hover:bg-slate-50"}`}
                >
                  <span className="w-5 shrink-0 text-right tabular-nums text-slate-600">{i + 1}.</span>
                  {s.title}
                </a>
              </li>
            ))}
          </ol>
        </nav>

        <div className="min-w-0 space-y-5">
          <Section id="scope" index={0}>
            <div className="grid gap-6 lg:grid-cols-2">
              <DataTable
                head={[{ label: "Field" }, { label: "Value" }]}
                rows={[
                  [<strong key="p">Project</strong>, doc.projectKey || "—"],
                  [<strong key="r">Release</strong>, doc.release || "—"],
                  [<strong key="y">Year</strong>, doc.year === null ? "—" : String(doc.year)],
                  [<strong key="s">Squad</strong>, doc.squad || "—"],
                  ...(doc.sourceUrl
                    ? [[<strong key="l">Source</strong>, sourceLink ? <a key="a" href={sourceLink} target="_blank" rel="noopener noreferrer" className="break-all text-blue-700 hover:underline">{doc.sourceUrl}</a> : doc.sourceUrl]]
                    : []),
                ]}
              />
              <div className="space-y-4">
                <div>
                  <h3 className="mb-1.5 font-semibold text-slate-950">In-scope items</h3>
                  <Bullets items={doc.inScope} />
                </div>
                <div>
                  <h3 className="mb-1.5 font-semibold text-slate-950">Out-of-scope items</h3>
                  <Bullets items={doc.outOfScope} />
                </div>
              </div>
            </div>
          </Section>

          <Section id="testing-performed" index={1}>
            {doc.testTypes.length > 0 ? (
              <DataTable
                head={[{ label: "Test level / type" }, { label: "Description & target" }, { label: "Environment" }, { label: "Execution status" }]}
                rows={doc.testTypes.map((t) => [
                  t.name,
                  t.description || "—",
                  t.environment || "—",
                  <span key="s" className={`font-medium ${TEST_STATUS_COLOR[t.status] ?? ""}`}>
                    {t.status}
                  </span>,
                ])}
              />
            ) : (
              <Nothing>No test levels or types recorded.</Nothing>
            )}
            {doc.effort.length > 0 && (
              <DataTable
                head={[{ label: "Activity" }, { label: "Planned effort (days)", right: true }, { label: "Actual effort (days)", right: true }]}
                rows={doc.effort.map((e) => [e.activity, e.planned, e.actual])}
                total={["Total days effort", totals.planned, totals.actual]}
              />
            )}
            {doc.effortNote && <p className="text-sm italic text-slate-600">Note: {doc.effortNote}</p>}
          </Section>

          <Section id="deviations" index={2}>
            <Bullets items={report.deviations} />
          </Section>
          <Section id="evaluation" index={3}>
            {report.exitCriteria.length > 0 && (
              <DataTable
                head={[{ label: "Exit criterion" }, { label: "Target" }, { label: "Actual" }, { label: "Result" }]}
                rows={report.exitCriteria.map((c) => [
                  c.criterion,
                  c.target || "—",
                  c.actual || "—",
                  c.result ? (
                    <span key="r" className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-medium ${RESULT_STYLE[c.result]}`}>
                      {c.result}
                    </span>
                  ) : (
                    "—"
                  ),
                ])}
              />
            )}
            {report.exitCriteria.length > 0 && report.evaluation.length === 0 ? null : <Bullets items={report.evaluation} />}
          </Section>
          <Section id="blockers" index={4}>
            <Prose text={report.blockers} />
          </Section>

          <Section
            id="measures"
            index={5}
            meta={
              <>
                <Info aria-hidden className="h-3.5 w-3.5" /> Source: entered in this report <span aria-hidden>|</span> Report updated: {updated}
              </>
            }
          >
            {points.length === 0 ? (
              <Nothing>No test progress recorded.</Nothing>
            ) : (
              <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_17rem]">
                <div>
                  <h3 className="mb-2 font-semibold text-slate-950">Planned vs Run Tests</h3>
                  <LineChart
                    title="Planned vs run tests"
                    series={[
                      { name: "Planned", color: "#2563eb", points: points.map((p) => ({ date: p.date, value: p.planned })) },
                      { name: "Run", color: "#16a34a", points: points.map((p) => ({ date: p.date, value: p.run })) },
                    ]}
                  />
                </div>
                <div className="grid grid-cols-2 content-start gap-3 lg:grid-cols-1">
                  <Stat label="Tests run" value={String(lastPoint.run)} hint={`as of ${formatYmd(lastPoint.date)}`} />
                  <Stat label="Planned" value={String(lastPoint.planned)} />
                  <Stat label="Run vs planned" value={pctOfPlan === null ? "—" : `${pctOfPlan}%`} />
                </div>
              </div>
            )}
            {points.length > 0 && (
              <details className="rounded-lg border border-slate-200 px-4 py-2 text-sm">
                <summary className="cursor-pointer font-medium text-slate-700">Show the {points.length} data rows</summary>
                <div className="mt-3">
                  <DataTable head={[{ label: "Date" }, { label: "Planned (cumulative)", right: true }, { label: "Run (cumulative)", right: true }]} rows={points.map((p) => [formatYmd(p.date), p.planned, p.run])} />
                </div>
              </details>
            )}
            {report.progress.note && <Prose text={report.progress.note} />}
          </Section>

          <Section
            id="defects"
            index={6}
            meta={
              <>
                <Info aria-hidden className="h-3.5 w-3.5" /> Source: Jira (live)
                {defects.kind === "ready" && (
                  <>
                    <span aria-hidden>|</span> Retrieved: {formatDateTime(defects.at, TIME_ZONE)}
                  </>
                )}
              </>
            }
          >
            <p className="text-sm text-slate-600">
              Scope:{" "}
              {epicScope.length > 0 ? (
                epicScope.map((e, i) => (
                  <span key={e.key}>
                    {i > 0 && ", "}
                    <JiraKey base={jiraBaseUrl} issueKey={e.key} className="font-medium" />
                    {e.summary ? ` (${e.summary})` : ""}
                  </span>
                ))
              ) : (
                <>all of {doc.projectKey || "the project"}</>
              )}
              . Counting {report.defects.types === "both" ? "bugs and defects" : report.defects.types === "bug" ? "bugs only" : "defects only"}.
            </p>
            {defects.kind === "loading" && <p className="text-sm text-slate-500">Loading the counts from Jira…</p>}
            {defects.kind === "none" && <Nothing>This report has no epics and no project key, so there is nothing to count.</Nothing>}
            {defects.kind === "error" && <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800">The Jira counts could not be loaded: {defects.message}</p>}
            {defects.kind === "ready" && (defects.data.totalItems === 0 ? (
              <Nothing>No bugs or defects found in this scope.</Nothing>
            ) : (
              <>
                <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,27rem)]">
                  <div>
                    <h3 className="mb-2 font-semibold text-slate-950">Defect Trend</h3>
                    <LineChart
                      title="Bugs and defects opened, closed and still open"
                      series={[
                        { name: "Opened (cumulative)", color: "#2563eb", points: defects.data.trend.points.map((p) => ({ date: p.date, value: p.opened })) },
                        { name: "Closed (cumulative)", color: "#16a34a", points: defects.data.trend.points.map((p) => ({ date: p.date, value: p.closed })) },
                        { name: "Open", color: "#dc2626", points: defects.data.trend.points.map((p) => ({ date: p.date, value: p.open })) },
                      ]}
                    />
                  </div>
                  <div>
                    <h3 className="mb-2 font-semibold text-slate-950">By severity</h3>
                    <DataTable
                      compact
                      head={[{ label: "Severity" }, { label: "Open", right: true }, { label: "Closed", right: true }, { label: "Total", right: true }, { label: "% of total", right: true }]}
                      rows={defects.data.severities.map((s) => {
                        const scope = { name: `${s.severity} severity`, severity: s.severity === "No severity" ? NO_SEVERITY : s.severity };
                        return [
                          s.severity,
                          <CountLink key="o" n={s.open} label={`${s.severity}, still open`} onOpen={() => openIssues("open", scope)} />,
                          <CountLink key="c" n={s.closed} label={`${s.severity}, closed`} onOpen={() => openIssues("closed", scope)} />,
                          <CountLink key="t" n={s.total} label={`${s.severity}, total`} onOpen={() => openIssues("total", scope)} />,
                          `${s.pct}%`,
                        ];
                      })}
                      total={[
                        "Total",
                        <CountLink key="o" onDark n={defects.data.trend.stillOpen} label="All severities, still open" onOpen={() => openIssues("open", { name: "All severities" })} />,
                        <CountLink key="c" onDark n={defects.data.trend.totalClosed} label="All severities, closed" onOpen={() => openIssues("closed", { name: "All severities" })} />,
                        <CountLink key="t" onDark n={defects.data.trend.totalOpened} label="All severities, total" onOpen={() => openIssues("total", { name: "All severities" })} />,
                        "100%",
                      ]}
                    />
                  </div>
                </div>
                <div>
                  <h3 className="mb-2 font-semibold text-slate-950">By epic</h3>
                  <DataTable
                    head={[{ label: "Epic" }, { label: "Bugs", right: true }, { label: "Defects", right: true }, { label: "Total", right: true }, { label: "Closed", right: true }, { label: "Still open", right: true }, { label: "% closed", right: true }]}
                    rows={defects.data.epics.slice(0, 60).map((e) => [
                      e.noEpic ? e.label : (
                        <span key={e.key}>
                          <JiraKey base={jiraBaseUrl} issueKey={e.key} className="font-medium" />
                          {e.label.endsWith(`(${e.key})`) && e.label.length > e.key.length + 3 ? ` · ${e.label.slice(0, -(e.key.length + 3)).trim()}` : ""}
                        </span>
                      ),
                      <CountLink key="b" n={e.bugs} label={`${e.label}, bugs`} onOpen={() => openIssues("bugs", { name: e.label, epic: e.key })} />,
                      <CountLink key="d" n={e.defects} label={`${e.label}, defects`} onOpen={() => openIssues("defects", { name: e.label, epic: e.key })} />,
                      <strong key="t">
                        <CountLink n={e.total} label={`${e.label}, total`} onOpen={() => openIssues("total", { name: e.label, epic: e.key })} />
                      </strong>,
                      <CountLink key="c" n={e.closed} label={`${e.label}, closed`} onOpen={() => openIssues("closed", { name: e.label, epic: e.key })} />,
                      <span key="o" className={e.open > 0 ? "font-semibold text-red-600" : "text-slate-500"}>
                        <CountLink n={e.open} label={`${e.label}, still open`} onOpen={() => openIssues("open", { name: e.label, epic: e.key })} />
                      </span>,
                      e.closedPct === null ? "—" : `${e.closedPct}%`,
                    ])}
                  />
                  {defects.data.epics.length > 60 && <p className="mt-2 text-xs italic text-slate-500">Showing 60 of {defects.data.epics.length} epics, most still-open first.</p>}
                  <p className="mt-2 text-xs italic text-slate-500">
                    Counted from {defects.data.totalItems} Jira issues, {formatYmd(defects.data.range.start)} to {formatYmd(defects.data.range.end)}. An item is closed on its resolution date.
                  </p>
                </div>
              </>
            ))}
            {report.defects.note && (
              <div>
                <h3 className="mb-1.5 font-semibold text-slate-950">Analysis</h3>
                <Prose text={report.defects.note} />
              </div>
            )}
          </Section>

          <Section id="risks" index={7}>
            {report.risks.points.length > 0 && (
              <>
                <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_17rem]">
                  <div>
                    <h3 className="mb-2 font-semibold text-slate-950">Risk Trend</h3>
                    <LineChart
                      title="Risk trend"
                      series={[
                        { name: "Risks open", color: "#475569", points: report.risks.points.map((p) => ({ date: p.date, value: openRisks(p) })) },
                        { name: "High", color: "#dc2626", points: report.risks.points.map((p) => ({ date: p.date, value: p.high })) },
                        { name: "Medium", color: "#d97706", points: report.risks.points.map((p) => ({ date: p.date, value: p.medium })) },
                        { name: "Low", color: "#2563eb", points: report.risks.points.map((p) => ({ date: p.date, value: p.low })) },
                      ]}
                    />
                  </div>
                  <div className="grid grid-cols-2 content-start gap-3 lg:grid-cols-1">
                    <Stat label="Risks open" value={String(openRisks(report.risks.points[report.risks.points.length - 1]))} hint={`as of ${formatYmd(report.risks.points[report.risks.points.length - 1].date)}`} />
                    <Stat label="High" value={String(report.risks.points[report.risks.points.length - 1].high)} />
                    <Stat label="Medium" value={String(report.risks.points[report.risks.points.length - 1].medium)} />
                    <Stat label="Low" value={String(report.risks.points[report.risks.points.length - 1].low)} />
                  </div>
                </div>
                <details className="rounded-lg border border-slate-200 px-4 py-2 text-sm">
                  <summary className="cursor-pointer font-medium text-slate-700">Show the {report.risks.points.length} data rows</summary>
                  <div className="mt-3">
                    <DataTable
                      head={[{ label: "Date" }, { label: "High open", right: true }, { label: "Medium open", right: true }, { label: "Low open", right: true }, { label: "Total open", right: true }]}
                      rows={report.risks.points.map((p) => [formatYmd(p.date), p.high, p.medium, p.low, openRisks(p)])}
                    />
                  </div>
                </details>
              </>
            )}
            {report.risks.note && <Prose text={report.risks.note} />}
            <div className="grid gap-5 lg:grid-cols-2">
              {([
                ["Residual risks (still open at release)", report.risks.residual],
                ["New risks (raised during testing)", report.risks.added],
              ] as const).map(([heading, rows]) => (
                <div key={heading}>
                  <h3 className="mb-2 font-semibold text-slate-950">{heading}</h3>
                  {rows.length === 0 ? <Nothing>None recorded.</Nothing> : <DataTable head={[{ label: "Id" }, { label: "Product risk" }]} rows={rows.map((r) => [r.id || "—", r.risk || "—"])} />}
                </div>
              ))}
            </div>
            {report.risks.clientNote && <p className="text-sm italic text-slate-600">{report.risks.clientNote}</p>}
          </Section>

          <Section id="deliverables" index={8}>
            <Prose text={report.deliverables} />
          </Section>
          <Section id="assets" index={9}>
            <Bullets items={report.assets} />
          </Section>
          <Section id="lessons" index={10}>
            <Bullets items={report.lessons} />
          </Section>

          <Section id="signoff" index={11}>
            <dl className="grid gap-4 sm:grid-cols-3">
              {[
                ["Test lead", report.testLead || "—"],
                ["Report date", formatYmd(report.reportDate) || "—"],
                ["Overall test status", report.overallStatus || "Not set"],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-sm text-slate-500">{label}</dt>
                  <dd className="mt-0.5 text-[15px] font-medium text-slate-950">{value}</dd>
                </div>
              ))}
            </dl>
            {report.signoffs.length === 0 ? (
              <Nothing>No approvers recorded.</Nothing>
            ) : (
              <DataTable
                head={[{ label: "Name" }, { label: "Role" }, { label: "Decision" }, { label: "Date" }]}
                rows={report.signoffs.map((s) => [
                  s.name,
                  s.role || "—",
                  <span key="d" className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${DECISION_STYLE[s.decision] ?? ""}`}>
                    {s.decision}
                  </span>,
                  formatYmd(s.date) || "—",
                ])}
              />
            )}
          </Section>
        </div>
      </div>
      {deleting && <DeleteReportDialog report={{ id: doc.id, release: doc.release, projectKey: doc.projectKey }} onClose={() => setDeleting(false)} onDeleted={() => router.push(hrefs.list)} />}
      {issues && <IssuesDialog reportId={doc.id} query={issues} jiraBaseUrl={jiraBaseUrl} onClose={() => setIssues(null)} />}
    </div>
  );
}
