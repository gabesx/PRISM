"use client";

import {
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  Download,
  Ellipsis,
  Eye,
  FileText,
  LayoutGrid,
  List,
  Plus,
  Search,
  Settings,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  COLUMN_LABELS,
  NONE,
  OPTIONAL_COLUMNS,
  PAGE_SIZES,
  RELEASE_STATES,
  RELEASE_STATE_LABELS,
  REVIEW_STATUSES,
  listFiltersActive,
  pageWindow,
  releaseVersion,
  toSearchParams,
  withFilters,
  withSize,
  withSort,
  type ListParams,
  type ListView,
  type OptionalColumn,
  type PageSize,
  type SortColumn,
} from "@/lib/performance/testReportListParams";
import DeleteReportDialog from "@/components/performance/report/DeleteReportDialog";
import { useFloatingMenu } from "@/components/performance/report/useFloatingMenu";
import { usePopover } from "@/components/performance/report/usePopover";
import { csvUrl, pdfUrl, useDownload, type Download as DownloadState } from "@/components/performance/report/useDownload";
import { RELEASE_STYLE, ReleasePill, STATUS_STYLE, StatusPill } from "@/components/performance/report/StatusPill";
import type { ListResult, ListRow } from "@/lib/performance/testReportQuery";

const PATH = "/qa/test-report-completion";
const API = "/api/qa/test-report-completion/export";

// The look follows the supplied reference: soft grey page, white rounded surfaces, navy text and actions.
const CARD = "rounded-2xl border border-slate-200/70 bg-white shadow-sm";
const FIELD =
  "w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-400";
const CHECK = "h-4 w-4 shrink-0 cursor-pointer rounded border-slate-300 accent-slate-900";
const ICON_BUTTON =
  "inline-flex h-8 w-7 items-center justify-center rounded-lg text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-500 disabled:opacity-40";

/** Columns that give way first when the table is too narrow for all of them (below 1440px wide). */
const NARROW_HIDDEN = "hidden min-[1440px]:table-cell";

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric", timeZone: "Asia/Jakarta" });

const hrefFor = (p: ListParams, extra: Record<string, string> = {}) => {
  const sp = toSearchParams(p);
  for (const [key, value] of Object.entries(extra)) sp.set(key, value);
  const qs = sp.toString();
  return qs ? `${PATH}?${qs}` : PATH;
};

const fromValue = (value: string) => (value === "" ? NONE : value);

function FilterSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-slate-100 px-5 py-4 first:border-t-0">
      <h3 className="mb-3 text-sm font-semibold text-slate-900">{title}</h3>
      {children}
    </section>
  );
}

const Count = ({ n }: { n: number }) => <span className="text-slate-400">({n})</span>;

function Select({ value, onChange, children, label }: { value: string; onChange: (v: string) => void; children: ReactNode; label: string }) {
  return (
    <div className="relative">
      <select aria-label={label} className={`${FIELD} appearance-none pr-9`} value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
      </select>
      <ChevronDown aria-hidden className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
    </div>
  );
}

const PROJECTS_SHOWN = 4;

function FilterPanel({ params, facets, onChange, onClear }: { params: ListParams; facets: ListResult["facets"]; onChange: (next: ListParams) => void; onClear: () => void }) {
  const [projectSearch, setProjectSearch] = useState("");
  const [allProjects, setAllProjects] = useState(false);
  const toggle = (list: string[], value: string) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

  const term = projectSearch.trim().toLowerCase();
  const matching = facets.projects.filter((f) => (f.value || "No project").toLowerCase().includes(term));
  // Collapsed: the biggest projects plus whatever is ticked, so a chosen filter never hides behind "More…".
  const shownProjects =
    term || allProjects ? matching : matching.filter((f, i) => i < PROJECTS_SHOWN || params.projects.includes(fromValue(f.value)));
  const hiddenCount = matching.length - shownProjects.length;

  return (
    <div>
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
        <h2 className="text-lg font-semibold text-slate-900">Filters</h2>
        <button type="button" onClick={() => listFiltersActive(params) && onClear()} className="text-sm text-slate-600 hover:text-slate-900 hover:underline">
          Clear all
        </button>
      </div>

      <FilterSection title="Project">
        <div className="relative">
          <input
            type="search"
            value={projectSearch}
            onChange={(e) => setProjectSearch(e.target.value)}
            placeholder="Search project..."
            aria-label="Search projects"
            className={`${FIELD} pr-9 [&::-webkit-search-cancel-button]:appearance-none`}
          />
          <ChevronDown aria-hidden className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
        </div>
        <ul className={`mt-3 space-y-2 text-sm ${allProjects || term ? "max-h-64 overflow-y-auto pr-1" : ""}`}>
          {shownProjects.map((f) => {
            const value = fromValue(f.value);
            return (
              <li key={value}>
                <label className="flex cursor-pointer items-center gap-3">
                  <input type="checkbox" className={CHECK} checked={params.projects.includes(value)} onChange={() => onChange(withFilters(params, { projects: toggle(params.projects, value) }))} />
                  <span className="min-w-0 truncate text-slate-900">
                    {f.value || "No project"} <Count n={f.count} />
                  </span>
                </label>
              </li>
            );
          })}
          {matching.length === 0 && <li className="text-xs text-slate-500">No project matches.</li>}
        </ul>
        {!term && (hiddenCount > 0 || allProjects) && matching.length > PROJECTS_SHOWN && (
          <button type="button" onClick={() => setAllProjects((v) => !v)} className="mt-2 pl-7 text-sm text-slate-600 hover:text-slate-900 hover:underline">
            {allProjects ? "Show less" : "More..."}
          </button>
        )}
      </FilterSection>

      <FilterSection title="Squad">
        <Select label="Squad" value={params.squad} onChange={(v) => onChange(withFilters(params, { squad: v }))}>
          <option value="">All squads</option>
          {facets.squads.map((f) => (
            <option key={f.value || NONE} value={fromValue(f.value)}>
              {f.value || "No squad"} ({f.count})
            </option>
          ))}
        </Select>
      </FilterSection>

      <FilterSection title="Year">
        <Select label="Year" value={params.year} onChange={(v) => onChange(withFilters(params, { year: v }))}>
          <option value="">All years</option>
          {facets.years.map((f) => (
            <option key={f.value || NONE} value={fromValue(f.value)}>
              {f.value || "No year"} ({f.count})
            </option>
          ))}
        </Select>
      </FilterSection>

      <FilterSection title="Status">
        <ul className="space-y-2.5 text-sm">
          {REVIEW_STATUSES.map((status) => (
            <li key={status}>
              <label className="flex cursor-pointer items-center gap-3">
                <input type="checkbox" className={CHECK} checked={params.statuses.includes(status)} onChange={() => onChange(withFilters(params, { statuses: toggle(params.statuses, status) }))} />
                <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${STATUS_STYLE[status].dot}`} />
                <span className="text-slate-900">
                  {status} <Count n={facets.statuses.find((f) => f.value === status)?.count ?? 0} />
                </span>
              </label>
            </li>
          ))}
        </ul>
      </FilterSection>

      <FilterSection title="Release">
        <ul className="space-y-2.5 text-sm">
          {RELEASE_STATES.map((state) => (
            <li key={state}>
              <label className="flex cursor-pointer items-center gap-3">
                <input type="checkbox" className={CHECK} checked={params.released.includes(state)} onChange={() => onChange(withFilters(params, { released: toggle(params.released, state) as typeof params.released }))} />
                <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${RELEASE_STYLE[state].dot}`} />
                <span className="text-slate-900">
                  {RELEASE_STATE_LABELS[state]} <Count n={facets.releases.find((f) => f.value === state)?.count ?? 0} />
                </span>
              </label>
            </li>
          ))}
        </ul>
      </FilterSection>
    </div>
  );
}

function SortHeader({ column, label, params, onSort, className = "" }: { column: SortColumn; label: string; params: ListParams; onSort: (c: SortColumn) => void; className?: string }) {
  const active = params.sort === column;
  return (
    <th scope="col" aria-sort={active ? (params.dir === "asc" ? "ascending" : "descending") : "none"} className={`px-1.5 py-3 text-left text-[13px] font-semibold text-slate-800 ${className}`}>
      <button type="button" onClick={() => onSort(column)} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded hover:text-slate-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-500">
        {label}
        <ChevronsUpDown aria-hidden className={`h-4 w-4 ${active ? "text-slate-900" : "text-slate-400"}`} />
        {active && <span className="sr-only">{params.dir === "asc" ? "sorted ascending" : "sorted descending"}</span>}
      </button>
    </th>
  );
}

function Pagination({ result, onPage }: { result: ListResult; onPage: (page: number) => void }) {
  const items = pageWindow(result.page, result.pages);
  const cell = "flex h-8 min-w-8 items-center justify-center rounded-lg px-2 text-sm disabled:opacity-40";
  return (
    <nav aria-label="Pagination" className="flex items-center gap-1">
      <button type="button" className={`${cell} text-slate-700 hover:bg-slate-100`} disabled={result.page <= 1} onClick={() => onPage(result.page - 1)} aria-label="Previous page">
        <ChevronLeft aria-hidden className="h-4 w-4" />
      </button>
      {items.map((n, i) =>
        n === null ? (
          <span key={`gap-${i}`} aria-hidden className="px-1 text-slate-500">
            ...
          </span>
        ) : (
          <button
            key={n}
            type="button"
            aria-current={n === result.page ? "page" : undefined}
            onClick={() => onPage(n)}
            className={`${cell} ${n === result.page ? "bg-slate-900 font-medium text-white" : "text-slate-700 hover:bg-slate-100"}`}
          >
            {n}
          </button>
        )
      )}
      <button type="button" className={`${cell} text-slate-700 hover:bg-slate-100`} disabled={result.page >= result.pages} onClick={() => onPage(result.page + 1)} aria-label="Next page">
        <ChevronRight aria-hidden className="h-4 w-4" />
      </button>
    </nav>
  );
}

function RowActions({ row, href, download, onDeleted }: { row: ListRow; href: string; download: DownloadState; onDeleted: () => void }) {
  const [menu, menuButtonRef, menuPanelRef] = useFloatingMenu(250);
  const [copied, setCopied] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const itemClass = "block w-full px-4 py-2 text-left text-sm text-slate-700 hover:bg-slate-50";
  return (
    <div className="flex items-center justify-end">
      <Link href={href} className={ICON_BUTTON} aria-label={`Open ${row.release}`} title="Open report">
        <Eye aria-hidden className="h-[18px] w-[18px]" />
      </Link>
      <button
        type="button"
        className={ICON_BUTTON}
        aria-label={`Download ${row.release} as PDF`}
        title="Download PDF"
        disabled={download.busy}
        onClick={() => download.run(pdfUrl(row.id), `test-completion-report-${row.id}.pdf`)}
      >
        <Download aria-hidden className="h-[18px] w-[18px]" />
      </button>
      <button ref={menuButtonRef} type="button" className={ICON_BUTTON} aria-label={`More actions for ${row.release}`} aria-haspopup="menu" aria-expanded={menu.open} onClick={menu.toggle}>
        <Ellipsis aria-hidden className="h-[18px] w-[18px]" />
      </button>
      {menu.pos &&
        createPortal(
          // Drawn in its own layer over the page, so the table's scrolling area can neither crop it nor paint over it.
          <div
            ref={menuPanelRef}
            role="menu"
            style={{ position: "fixed", right: menu.pos.right, top: menu.pos.top, bottom: menu.pos.bottom }}
            className="z-50 w-52 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 text-left shadow-lg"
          >
            <Link role="menuitem" href={href} className={itemClass} onClick={menu.close}>
              Open
            </Link>
            <a role="menuitem" href={href} target="_blank" rel="noopener noreferrer" className={itemClass} onClick={menu.close}>
              Open in new tab
            </a>
            <button
              type="button"
              role="menuitem"
              className={itemClass}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(new URL(href, window.location.origin).toString());
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1500);
                } catch {
                  // clipboard not allowed here; nothing to do
                }
                menu.close();
              }}
            >
              {copied ? "Link copied" : "Copy link"}
            </button>
            <button type="button" role="menuitem" className={itemClass} onClick={() => { menu.close(); void download.run(pdfUrl(row.id), `test-completion-report-${row.id}.pdf`); }}>
              Download PDF
            </button>
            <button type="button" role="menuitem" className={itemClass} onClick={() => { menu.close(); void download.run(csvUrl(row.id), `test-completion-report-${row.id}.csv`); }}>
              Download CSV
            </button>
            <div role="separator" className="my-1 border-t border-slate-100" />
            <button type="button" role="menuitem" className="block w-full px-4 py-2 text-left text-sm font-medium text-red-600 hover:bg-red-50" onClick={() => { menu.close(); setDeleting(true); }}>
              Delete…
            </button>
          </div>,
          document.body
        )}
      {deleting && (
        <DeleteReportDialog
          report={{ id: row.id, release: row.release, projectKey: row.projectKey }}
          onClose={() => setDeleting(false)}
          onDeleted={() => {
            setDeleting(false);
            onDeleted();
          }}
        />
      )}
    </div>
  );
}

export default function TestReportList({ params, result }: { params: ListParams; result: ListResult }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const [searchKey, setSearchKey] = useState(0);
  const timer = useRef<number | null>(null);
  const [exportOpen, setExportOpen, exportRef] = usePopover();
  const [columnsOpen, setColumnsOpen, columnsRef] = usePopover();
  const download = useDownload();
  const afterDelete = () => {
    setSelected([]);
    startTransition(() => router.refresh());
  };

  const go = (next: ListParams, replace = false) => startTransition(() => (replace ? router.replace(hrefFor(next)) : router.push(hrefFor(next))));
  const clearAll = () => {
    setSearchKey((k) => k + 1);
    setSelected([]);
    go(withFilters(params, { q: "", projects: [], squad: "", year: "", statuses: [] }));
  };
  const onSearch = (value: string) => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => go(withFilters(params, { q: value.trim() }), true), 350);
  };
  const setView = (view: ListView) => go({ ...params, view }, true);
  const toggleColumn = (column: OptionalColumn) =>
    go({ ...params, hide: params.hide.includes(column) ? params.hide.filter((c) => c !== column) : [...params.hide, column] }, true);

  const show = (column: OptionalColumn) => !params.hide.includes(column);
  const totalAll = result.facets.statuses.reduce((n, f) => n + f.count, 0);
  const first = result.total === 0 ? 0 : (result.page - 1) * result.size + 1;
  const last = Math.min(result.total, result.page * result.size);
  const pageIds = result.rows.map((r) => r.id);
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.includes(id));
  const active = listFiltersActive(params);
  const onSort = (c: SortColumn) => go(withSort(params, c));
  const toggleRow = (id: number) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  const exportCsv = (ids?: number[]) => {
    setExportOpen(false);
    const sp = toSearchParams(params);
    for (const key of ["page", "size", "view", "hide"]) sp.delete(key);
    if (ids) sp.set("ids", ids.join(","));
    void download.run(`${API}?${sp}`, "test-completion-reports.csv");
  };

  let body: ReactNode;
  if (totalAll === 0) {
    body = (
      <div className="px-6 py-16 text-center">
        <p className="text-sm font-medium text-slate-900">No documents yet</p>
        <p className="mt-1 text-sm text-slate-500">Add the first one to start a report for a project release.</p>
        <Link href={`${PATH}?id=new`} className="mt-4 inline-flex items-center gap-2 rounded-full bg-slate-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-slate-700">
          <Plus aria-hidden className="h-4 w-4" /> Add document
        </Link>
      </div>
    );
  } else if (result.rows.length === 0) {
    body = (
      <div className="px-6 py-16 text-center">
        <p className="text-sm font-medium text-slate-900">No documents match</p>
        <p className="mt-1 text-sm text-slate-500">Try a different search, or clear the filters.</p>
        {active && (
          <button type="button" className="mt-4 rounded-full border border-slate-300 px-4 py-1.5 text-sm text-slate-700 hover:bg-slate-50" onClick={clearAll}>
            Clear filters
          </button>
        )}
      </div>
    );
  } else if (params.view === "grid") {
    body = (
      <ul className="grid gap-3 px-4 pb-4 sm:grid-cols-2 2xl:grid-cols-3">
        {result.rows.map((row) => {
          const open = hrefFor(params, { id: String(row.id) });
          const version = releaseVersion(row.release);
          return (
            <li key={row.id} className="flex flex-col gap-3 rounded-xl border border-slate-200 p-4 hover:border-slate-300">
              <div className="flex items-start gap-3">
                <input type="checkbox" className={`${CHECK} mt-1`} aria-label={`Select ${row.release}`} checked={selected.includes(row.id)} onChange={() => toggleRow(row.id)} />
                <Link href={open} title={row.release} className="flex min-w-0 flex-1 items-start gap-2 font-semibold text-slate-900 underline decoration-slate-300 underline-offset-2 hover:decoration-slate-900">
                  <FileText aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-slate-500" />
                  <span className="line-clamp-2">{row.release}</span>
                </Link>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {show("status") && <StatusPill status={row.status} />}
              </div>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
                {show("project") && (<><dt className="text-slate-500">Project</dt><dd className="text-slate-900">{row.projectKey || "—"}</dd></>)}
                {show("squad") && (<><dt className="text-slate-500">Squad</dt><dd className="truncate text-slate-900">{row.squad || "—"}</dd></>)}
                {show("release") && (<><dt className="text-slate-500">Release</dt><dd className="text-slate-900">{version || "—"}</dd></>)}
                {show("year") && (<><dt className="text-slate-500">Year</dt><dd className="tabular-nums text-slate-900">{row.year ?? "—"}</dd></>)}
                {show("released") && (<><dt className="text-slate-500">Released</dt><dd><ReleasePill showProgress state={row.releaseState} date={row.releasedOn} done={row.checklistDone} total={row.checklistTotal} /></dd></>)}
                {show("updated") && (<><dt className="text-slate-500">Updated</dt><dd className="text-slate-900">{formatDate(row.updatedAt)}</dd></>)}
              </dl>
              <div className="mt-auto border-t border-slate-100 pt-2">
                <RowActions row={row} href={open} download={download} onDeleted={afterDelete} />
              </div>
            </li>
          );
        })}
      </ul>
    );
  } else {
    body = (
      <div className="overflow-x-auto">
        <table className="w-full min-w-[800px] text-[13px]">
          <thead className="border-y border-slate-200 bg-slate-50">
            <tr>
              <th scope="col" className="w-9 px-2.5 py-3">
                <input type="checkbox" className={CHECK} aria-label="Select all reports on this page" checked={allOnPage} onChange={() => setSelected((s) => (allOnPage ? s.filter((id) => !pageIds.includes(id)) : [...new Set([...s, ...pageIds])]))} />
              </th>
              <SortHeader column="title" label="Report Title" params={params} onSort={onSort} />
              {show("project") && <SortHeader column="project" label="Project" params={params} onSort={onSort} />}
              {show("squad") && <SortHeader column="squad" label="Squad" params={params} onSort={onSort} />}
              {show("release") && <SortHeader column="release" label="Release" params={params} onSort={onSort} className={NARROW_HIDDEN} />}
              {show("year") && <SortHeader column="year" label="Year" params={params} onSort={onSort} className={NARROW_HIDDEN} />}
              {show("status") && <SortHeader column="status" label="Status" params={params} onSort={onSort} />}
              {show("released") && <SortHeader column="released" label="Released" params={params} onSort={onSort} />}
              {show("updated") && <SortHeader column="updated" label="Last Updated" params={params} onSort={onSort} />}
              <th scope="col" className="sticky right-0 bg-slate-50 px-1.5 py-3 text-right text-[13px] font-semibold text-slate-800 shadow-[-8px_0_8px_-8px_rgba(15,23,42,0.15)]">
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {result.rows.map((row) => {
              const open = hrefFor(params, { id: String(row.id) });
              const version = releaseVersion(row.release);
              return (
                <tr key={row.id} className="group hover:bg-slate-50/70 focus-within:bg-slate-50/70">
                  <td className="px-2.5 py-3">
                    <input type="checkbox" className={CHECK} aria-label={`Select ${row.release}`} checked={selected.includes(row.id)} onChange={() => toggleRow(row.id)} />
                  </td>
                  <td className="max-w-[14rem] px-1.5 py-3">
                    <Link href={open} title={row.release} className="flex items-center gap-2.5 font-semibold text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-500">
                      <FileText aria-hidden className="h-[18px] w-[18px] shrink-0 text-slate-500" />
                      <span className="truncate underline decoration-slate-400 underline-offset-2 hover:decoration-slate-900">{row.release}</span>
                    </Link>
                  </td>
                  {show("project") && <td className="whitespace-nowrap px-1.5 py-3 text-slate-800">{row.projectKey || <span className="text-slate-400">—</span>}</td>}
                  {show("squad") && <td className="max-w-[8.5rem] truncate whitespace-nowrap px-1.5 py-3 text-slate-800" title={row.squad || undefined}>{row.squad || <span className="text-slate-400">—</span>}</td>}
                  {show("release") && <td className={`px-1.5 py-3 tabular-nums text-slate-800 ${NARROW_HIDDEN}`}>{version || <span className="text-slate-400">—</span>}</td>}
                  {show("year") && <td className={`px-1.5 py-3 tabular-nums text-slate-800 ${NARROW_HIDDEN}`}>{row.year ?? <span className="text-slate-400">—</span>}</td>}
                  {show("status") && (
                    <td className="px-1.5 py-3">
                      <StatusPill status={row.status} />
                    </td>
                  )}
                  {show("released") && (
                    <td className="px-1.5 py-3">
                      <ReleasePill state={row.releaseState} date={row.releasedOn} done={row.checklistDone} total={row.checklistTotal} />
                    </td>
                  )}
                  {show("updated") && (
                    <td className="whitespace-nowrap px-1.5 py-3 tabular-nums text-slate-800">
                      <span className="inline-flex items-center gap-1.5">
                        <Calendar aria-hidden className="h-[15px] w-[15px] text-slate-500" />
                        {formatDate(row.updatedAt)}
                      </span>
                    </td>
                  )}
                  <td className="sticky right-0 bg-white px-1.5 py-3 shadow-[-8px_0_8px_-8px_rgba(15,23,42,0.15)] group-hover:bg-slate-50 group-focus-within:bg-slate-50">
                    <RowActions row={row} href={open} download={download} onDeleted={afterDelete} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  const toggleBase = "inline-flex h-10 w-11 items-center justify-center text-slate-700";

  return (
    <div className="mx-auto max-w-[1560px] space-y-5 px-4 py-4">
      <header className={`${CARD} px-7 py-6`}>
        <p className="text-sm text-slate-500">Quality assurance</p>
        <div className="mt-1 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-[2rem] font-bold leading-tight tracking-tight text-slate-950">Test Completion Reports</h1>
            <p className="mt-2 max-w-3xl text-[15px] text-slate-500">Manage test completion reports by project, squad and release. One document per Jira project and release.</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div ref={exportRef} className="relative">
              <button
                type="button"
                className="inline-flex h-11 items-center gap-2 rounded-full border border-slate-300 bg-white px-5 text-[15px] font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50"
                aria-haspopup="menu"
                aria-expanded={exportOpen}
                disabled={download.busy || totalAll === 0}
                onClick={() => setExportOpen((v) => !v)}
              >
                <Download aria-hidden className="h-4 w-4" />
                {download.busy ? "Exporting…" : "Export"}
                <ChevronDown aria-hidden className="h-4 w-4" />
              </button>
              {exportOpen && (
                <div role="menu" className="absolute right-0 z-20 mt-2 w-72 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 text-sm shadow-lg">
                  <button type="button" role="menuitem" className="block w-full px-4 py-2.5 text-left hover:bg-slate-50" onClick={() => exportCsv()}>
                    CSV: {active ? "filtered" : "all"} reports ({result.total.toLocaleString()})
                  </button>
                  <button type="button" role="menuitem" disabled={selected.length === 0} className="block w-full px-4 py-2.5 text-left hover:bg-slate-50 disabled:text-slate-400 disabled:hover:bg-transparent" onClick={() => exportCsv(selected)}>
                    CSV: selected reports ({selected.length})
                  </button>
                </div>
              )}
            </div>
            <Link href={hrefFor(params, { id: "new" })} className="inline-flex h-11 items-center gap-2 rounded-full bg-slate-900 px-6 text-[15px] font-medium text-white shadow-sm hover:bg-slate-700">
              <Plus aria-hidden className="h-4 w-4" />
              Add document
            </Link>
          </div>
        </div>
      </header>
      {(download.error || download.notice) && (
        <p
          role={download.error ? "alert" : "status"}
          className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-2.5 text-sm ${
            download.error ? "border-red-200 bg-red-50 text-red-800" : "border-amber-200 bg-amber-50 text-amber-800"
          }`}
        >
          <span>{download.error ?? `Downloaded, with a note: ${download.notice}`}</span>
          <button type="button" className="underline" onClick={download.clear}>
            Dismiss
          </button>
        </p>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 xl:grid-cols-[16.5rem_minmax(0,1fr)]">
        {filtersOpen && <div className="fixed inset-0 z-30 bg-slate-900/40 xl:hidden" onClick={() => setFiltersOpen(false)} aria-hidden />}
        <aside aria-label="Filters" className={`${CARD} ${filtersOpen ? "fixed inset-y-0 left-0 z-40 block w-80 max-w-[90vw] overflow-y-auto rounded-none" : "hidden"} xl:static xl:z-auto xl:block xl:w-auto xl:max-w-none xl:overflow-visible xl:rounded-2xl`}>
          <div className="flex justify-end px-3 pt-3 xl:hidden">
            <button type="button" className="rounded-full border border-slate-300 px-3 py-1 text-xs text-slate-700 hover:bg-slate-50" onClick={() => setFiltersOpen(false)}>
              Close
            </button>
          </div>
          <FilterPanel
            params={params}
            facets={result.facets}
            onChange={(next) => {
              setSelected([]);
              go(next);
            }}
            onClear={clearAll}
          />
        </aside>

        <section className={`${CARD} min-w-0 pt-5`} aria-busy={pending}>
          <div className="space-y-4 px-5 pb-4">
            <div className="flex items-center gap-3">
              <button type="button" className="inline-flex h-10 shrink-0 items-center rounded-xl border border-slate-300 px-3 text-sm text-slate-700 hover:bg-slate-50 xl:hidden" onClick={() => setFiltersOpen(true)}>
                Filters{active ? " •" : ""}
              </button>
              <div className="relative min-w-0 flex-1">
                <Search aria-hidden className="pointer-events-none absolute left-4 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-slate-600" />
                <input
                  key={searchKey}
                  type="search"
                  defaultValue={params.q}
                  onChange={(e) => onSearch(e.target.value)}
                  placeholder="Search reports by title, project, release or keywords..."
                  aria-label="Search reports"
                  className="h-11 w-full rounded-xl border border-slate-300 bg-white pl-11 pr-4 text-[15px] text-slate-800 placeholder:text-slate-500 focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-400"
                />
              </div>
              <div className="hidden items-center gap-2 sm:flex">
                <span className="text-sm text-slate-600">View:</span>
                <div role="group" aria-label="View" className="inline-flex overflow-hidden rounded-xl border border-slate-300">
                  <button type="button" aria-label="List view" aria-pressed={params.view === "list"} title="List view" onClick={() => setView("list")} className={`${toggleBase} ${params.view === "list" ? "bg-slate-100" : "bg-white hover:bg-slate-50"}`}>
                    <List aria-hidden className="h-5 w-5" />
                  </button>
                  <button type="button" aria-label="Grid view" aria-pressed={params.view === "grid"} title="Grid view" onClick={() => setView("grid")} className={`${toggleBase} border-l border-slate-300 ${params.view === "grid" ? "bg-slate-100" : "bg-white hover:bg-slate-50"}`}>
                    <LayoutGrid aria-hidden className="h-5 w-5" />
                  </button>
                </div>
              </div>
              <div ref={columnsRef} className="relative">
                <button type="button" aria-label="Choose columns" title="Choose columns" aria-haspopup="menu" aria-expanded={columnsOpen} onClick={() => setColumnsOpen((v) => !v)} className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50">
                  <Settings aria-hidden className="h-[18px] w-[18px]" />
                </button>
                {columnsOpen && (
                  <div role="menu" className="absolute right-0 z-20 mt-2 w-56 rounded-xl border border-slate-200 bg-white p-3 text-sm shadow-lg">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="font-semibold text-slate-900">Columns</span>
                      {params.hide.length > 0 && (
                        <button type="button" className="text-xs text-slate-600 hover:underline" onClick={() => go({ ...params, hide: [] }, true)}>
                          Show all
                        </button>
                      )}
                    </div>
                    <ul className="space-y-2">
                      {OPTIONAL_COLUMNS.map((column) => (
                        <li key={column}>
                          <label className="flex cursor-pointer items-center gap-3">
                            <input type="checkbox" className={CHECK} checked={show(column)} onChange={() => toggleColumn(column)} />
                            {COLUMN_LABELS[column]}
                          </label>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 text-xs text-slate-500">Report title and actions are always shown.</p>
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 text-[15px] text-slate-700">
              <span role="status">
                {result.total === 0 ? "No reports" : `Showing ${first.toLocaleString()}–${last.toLocaleString()} of ${result.total.toLocaleString()} ${result.total === 1 ? "report" : "reports"}`}
                {active && totalAll !== result.total && <span className="text-slate-400"> (of {totalAll.toLocaleString()})</span>}
                {selected.length > 0 && <span className="ml-2 text-slate-500">· {selected.length} selected</span>}
                {pending && <span className="ml-2 text-xs text-slate-400">Updating…</span>}
              </span>
              <div className="flex flex-wrap items-center gap-5">
                <label className="flex items-center gap-2">
                  <span className="text-slate-600">Rows per page:</span>
                  <span className="relative">
                    <select aria-label="Rows per page" className="appearance-none rounded-lg border border-slate-300 bg-white py-1.5 pl-3 pr-8 text-[15px] text-slate-800" value={params.size} onChange={(e) => go(withSize(params, Number(e.target.value) as PageSize))}>
                      {PAGE_SIZES.map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                    <ChevronDown aria-hidden className="pointer-events-none absolute right-2 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                  </span>
                </label>
                {result.pages > 1 && <Pagination result={result} onPage={(page) => go({ ...params, page })} />}
              </div>
            </div>
          </div>
          <div className={pending ? "opacity-60 transition-opacity" : "transition-opacity"}>{body}</div>
          {result.pages > 1 && result.rows.length > 10 && (
            <div className="flex justify-end border-t border-slate-100 px-5 py-3">
              <Pagination result={result} onPage={(page) => go({ ...params, page })} />
            </div>
          )}
          {result.rows.length > 0 && <div className="pb-2" />}
        </section>
      </div>
    </div>
  );
}
