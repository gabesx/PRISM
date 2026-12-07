"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import ScopeSection, { type SavedScope } from "@/components/performance/ScopeSection";
import TestingPerformedSection, { type SavedTestingPerformed } from "@/components/performance/TestingPerformedSection";
import { DefectsSection, ProgressSection, RisksSection } from "@/components/performance/report/MeasuresSections";
import {
  AssetsSection,
  BlockersSection,
  DeliverablesSection,
  DeviationsSection,
  EvaluationSection,
  LessonsSection,
  SignoffSection,
  StatusBadge,
} from "@/components/performance/report/OtherSections";
import { BUTTON, BUTTON_PRIMARY, CARD, FACT_LABEL, PageHeader } from "@/components/performance/report/shared";
import { defaultChecklist, type ChecklistItem } from "@/lib/performance/testReportRelease";
import { EMPTY_REPORT, prepareForSave, type ReportSections } from "@/lib/performance/testReportSections";
import { pdfUrl, useDownload } from "@/components/performance/report/useDownload";
import TestReportView from "@/components/performance/TestReportView";
import { reviewStatusOf } from "@/lib/performance/testReportListParams";
import { useUnsavedChanges } from "@/lib/useUnsavedChanges";

type Section = { id: string; title: string; body?: ReactNode };

export type ReportDocument = SavedScope &
  SavedTestingPerformed & {
    report: ReportSections;
    /** The date the release went (or goes) live, as Y-m-d, or "" when not set. */
    releasedOn: string;
    releaseChecklist: ChecklistItem[];
    updatedAt: string;
  };

// Sections the report will have but that are not built yet.
const PLANNED_SECTIONS = ["References"];

export type ReportHrefs = {
  /** The list, with the viewer's filters. */
  list: string;
  /** The list filtered to this report's project. */
  project: string;
  /** This report in the read-only view. Empty for a report that has not been saved yet. */
  view: string;
  /** This report in the editor. */
  edit: string;
};

/**
 * One report. An existing report opens read-only, so nothing can be changed by accident; Edit opens the editor with all twelve
 * sections. A new report goes straight to the editor.
 */
export default function TestReportCompletionView({
  mode,
  initialDocument,
  hrefs,
  squadOptions,
  jiraBaseUrl,
  defaultTestingPerformed,
}: {
  mode: "view" | "edit";
  initialDocument: ReportDocument | null;
  hrefs: ReportHrefs;
  squadOptions: string[];
  jiraBaseUrl: string | null;
  defaultTestingPerformed: SavedTestingPerformed;
}) {
  const [doc, setDoc] = useState<ReportDocument | null>(initialDocument);

  const merge = (patch: Partial<ReportDocument> & { id: number }) =>
    setDoc(
      (prev) =>
        ({
          ...(prev ?? { projectKey: "", release: "", year: null, squad: "", sourceUrl: "", inScope: [], outOfScope: [], ...defaultTestingPerformed, report: EMPTY_REPORT, releasedOn: "", releaseChecklist: defaultChecklist() }),
          ...patch,
          updatedAt: new Date().toISOString(),
        }) as ReportDocument
    );

  if (mode === "view" && initialDocument) {
    return <TestReportView doc={initialDocument} status={reviewStatusOf(initialDocument.report.signoffs.map((s) => s.decision))} hrefs={hrefs} jiraBaseUrl={jiraBaseUrl} />;
  }

  return (
    <ReportDetail
      current={doc}
      documentId={doc?.id ?? null}
      backHref={hrefs.list}
      viewHref={doc ? (initialDocument ? hrefs.view : `${hrefs.list}${hrefs.list.includes("?") ? "&" : "?"}id=${doc.id}`) : null}
      squadOptions={squadOptions}
      jiraBaseUrl={jiraBaseUrl}
      defaultTestingPerformed={defaultTestingPerformed}
      onScopeSaved={(scope) => {
        merge(scope);
        // A document saved for the first time gets its own address, so a reload or a shared link opens it.
        const url = new URL(window.location.href);
        if (url.searchParams.get("id") !== String(scope.id)) {
          url.searchParams.set("id", String(scope.id));
          url.searchParams.set("edit", "1");
          window.history.replaceState(null, "", url);
        }
      }}
      onTestingSaved={(data) => doc && merge({ id: doc.id, ...data })}
      onReportSaved={(report) => doc && merge({ id: doc.id, report })}
    />
  );
}

function ReportDetail({
  current,
  documentId,
  backHref,
  viewHref,
  squadOptions,
  jiraBaseUrl,
  defaultTestingPerformed,
  onScopeSaved,
  onTestingSaved,
  onReportSaved,
}: {
  current: ReportDocument | null;
  documentId: number | null;
  backHref: string;
  viewHref: string | null;
  squadOptions: string[];
  jiraBaseUrl: string | null;
  defaultTestingPerformed: SavedTestingPerformed;
  onScopeSaved: (scope: SavedScope) => void;
  onTestingSaved: (data: SavedTestingPerformed) => void;
  onReportSaved: (report: ReportSections) => void;
}) {
  const [draft, setDraft] = useState<ReportSections>(current?.report ?? EMPTY_REPORT);
  const [savedJson, setSavedJson] = useState(() => JSON.stringify(prepareForSave(current?.report ?? EMPTY_REPORT)));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const dirty = JSON.stringify(prepareForSave(draft)) !== savedJson;
  const { dialog } = useUnsavedChanges(dirty);
  const download = useDownload();
  const update = (patch: Partial<ReportSections>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setNotice(null);
  };

  async function saveReport() {
    if (documentId === null) return;
    const toSave = prepareForSave(draft);
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/qa/test-report-completion/report", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: documentId, report: toSave }),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setSavedJson(JSON.stringify(toSave));
        onReportSaved(toSave);
        setNotice({ ok: true, text: "Sections 3 to 12 saved." });
      } else {
        setNotice({ ok: false, text: json.message ?? "Failed to save." });
      }
    } catch {
      setNotice({ ok: false, text: "Network error. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  const props = { report: draft, update };
  const sections: Section[] = [
    { id: "scope", title: "1. Scope", body: <ScopeSection initial={current} squadOptions={squadOptions} onSaved={onScopeSaved} /> },
    {
      id: "testing-performed",
      title: "2. Testing Performed",
      body: (
        <TestingPerformedSection
          initial={current ?? defaultTestingPerformed}
          documentId={documentId}
          target={current ? `${current.projectKey} / ${current.release}` : null}
          onSaved={onTestingSaved}
        />
      ),
    },
    { id: "deviations", title: "3. Deviations from Planned Testing", body: <DeviationsSection {...props} /> },
    { id: "evaluation", title: "4. Test Completion Evaluation", body: <EvaluationSection {...props} /> },
    { id: "blockers", title: "5. Factors that Blocked Progress", body: <BlockersSection {...props} /> },
    { id: "measures", title: "6. Test Measures & Progress", body: <ProgressSection {...props} /> },
    {
      id: "defects",
      title: "7. Defect Trend & Analysis",
      body: <DefectsSection {...props} projectKey={current?.projectKey ?? null} savedDocument={current !== null} jiraBaseUrl={jiraBaseUrl} />,
    },
    { id: "risks", title: "8. Risk Trend & Residual Risks", body: <RisksSection {...props} /> },
    { id: "deliverables", title: "9. Test Deliverables", body: <DeliverablesSection {...props} /> },
    { id: "assets", title: "10. Reusable Test Assets", body: <AssetsSection {...props} /> },
    { id: "lessons", title: "11. Lessons Learned", body: <LessonsSection {...props} /> },
    { id: "signoff", title: "12. Sign-off & Approvals", body: <SignoffSection {...props} /> },
  ];

  const facts: { label: string; value: ReactNode }[] = [
    { label: "Project / Release", value: current ? `${current.projectKey} / ${current.release}` : "New document" },
    { label: "Year", value: current?.year ?? "—" },
    { label: "Squad", value: current?.squad || "—" },
    { label: "Test Lead", value: draft.testLead || "—" },
    { label: "Report Date", value: draft.reportDate || "—" },
    { label: "Overall Test Status", value: <StatusBadge status={draft.overallStatus} /> },
  ];

  return (
    <div className="mx-auto max-w-[1280px] space-y-4 px-4 py-4">
      {dialog}
      <PageHeader
        title={current ? `${current.projectKey} · ${current.release}` : "New Test Completion Report"}
        description="Summarizes testing activities, results, metrics, deviations, and overall quality assessment for the reporting period."
        actions={
          <>
            <button
              type="button"
              className={BUTTON}
              disabled={documentId === null || download.busy}
              title={
                documentId === null
                  ? "Save Scope first"
                  : dirty
                    ? "The PDF is made from the saved report. Unsaved changes are not included."
                    : "Download this report as a PDF"
              }
              onClick={() => documentId !== null && download.run(pdfUrl(documentId), `test-completion-report-${documentId}.pdf`)}
            >
              {download.busy ? "Preparing PDF…" : "Download PDF"}
            </button>
            {viewHref && (
              <Link href={viewHref} className={BUTTON_PRIMARY}>
                Done editing
              </Link>
            )}
            <Link href={backHref} className={BUTTON}>
              ← All documents
            </Link>
          </>
        }
      />

      {(download.error || download.notice) && (
        <p
          role={download.error ? "alert" : "status"}
          className={`flex items-start justify-between gap-3 rounded-lg border px-3 py-2 text-sm ${
            download.error ? "border-red-200 bg-red-50 text-red-800" : "border-amber-200 bg-amber-50 text-amber-800"
          }`}
        >
          <span>{download.error ?? `PDF downloaded, with a note: ${download.notice}`}</span>
          <button type="button" className="underline" onClick={download.clear}>
            Dismiss
          </button>
        </p>
      )}
      {dirty && documentId !== null && <p className="-mt-2 text-xs text-slate-500">The PDF is made from the saved report; unsaved changes in sections 3 to 12 are not included.</p>}

      <dl className={`${CARD} grid gap-4 px-6 py-4 sm:grid-cols-2 lg:grid-cols-3`}>
        {facts.map(({ label, value }) => (
          <div key={label} className="min-w-0">
            <dt className={FACT_LABEL}>{label}</dt>
            <dd className="mt-1 truncate text-sm text-slate-800">{value}</dd>
          </div>
        ))}
      </dl>

      <div className="grid items-start gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
        <nav aria-label="Report sections" className={`${CARD} p-3 lg:sticky lg:top-4`}>
          <ul className="space-y-0.5 text-sm">
            {sections.map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`} className="block rounded-md px-2 py-1.5 font-medium text-slate-800 hover:bg-slate-100">
                  {s.title}
                </a>
              </li>
            ))}
          </ul>
          <details className="mt-2 border-t border-slate-100 pt-2">
            <summary className="cursor-pointer px-2 py-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
              Not built yet ({PLANNED_SECTIONS.length})
            </summary>
            <ul className="mt-1 space-y-0.5">
              {PLANNED_SECTIONS.map((title) => (
                <li key={title} className="px-2 py-1 text-xs text-slate-400">
                  {title}
                </li>
              ))}
            </ul>
          </details>
        </nav>

        <div className="min-w-0 space-y-4">
          <div
            className={`${CARD} sticky top-2 z-10 flex flex-wrap items-center gap-3 px-4 py-2.5 ${dirty ? "ring-1 ring-amber-300" : ""}`}
            role="status"
          >
            <button type="button" className={BUTTON_PRIMARY} disabled={busy || !dirty || documentId === null} onClick={saveReport}>
              {busy ? "Saving…" : "Save sections 3 to 12"}
            </button>
            <span className="text-xs text-slate-500">
              {documentId === null
                ? "Save Scope first, then sections 3 to 12 can be saved."
                : dirty
                  ? "Unsaved changes in sections 3 to 12."
                  : "All changes in sections 3 to 12 are saved."}
            </span>
            {notice && <span className={`text-xs ${notice.ok ? "text-emerald-700" : "text-red-600"}`}>{notice.text}</span>}
          </div>
          {sections.map(({ id, title, body }) => (
            <section key={id} id={id} className={`${CARD} scroll-mt-16 px-6 py-5`}>
              <h2 className="border-b border-slate-100 pb-3 text-base font-semibold text-slate-900">{title}</h2>
              {body}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
