import { EmptyState } from "@/components/prism/EmptyState";
import Link from "next/link";
import { IDENTITY_MESSAGES } from "@/lib/prism/pulls/messages";
import { withoutState } from "@/lib/prism/pulls/search";
import { MAX_EXPORT_ROWS, VIEW_PATHS, VIEW_TITLES } from "@/lib/prism/pulls/http";
import type { Facets, Freshness, ListResult } from "@/lib/prism/pulls/list";
import PrRow from "./PrRow";
import PrToolbar from "./PrToolbar";
import SavedViews from "./SavedViews";
import SearchHelp from "./SearchHelp";
import type { SavedView } from "@/lib/prism/pulls/savedViews";
import { timeAgo } from "@/lib/prism/time";

// The pull request list page (all four views share it). Server-rendered: tabs, pagination and every state are plain links and text.

const SUBTITLE = {
  all: "Pull requests from the repositories you have been granted.",
  authored: "Pull requests opened by your linked GitHub account.",
  assigned: "Pull requests where you are the executor: set in the dashboard, or the GitHub author when nobody is set.",
  "review-requests": "Pull requests that ask your linked GitHub account for a review.",
} as const;

function Notice({ tone, title, children }: { tone: "info" | "warn"; title: string; children?: React.ReactNode }) {
  return (
    <div role={tone === "warn" ? "alert" : "status"} className={`rounded-xl border p-4 text-sm ${tone === "warn" ? "border-amber-200 bg-amber-50 text-amber-900" : "border-slate-200 bg-white text-slate-700"}`}>
      <p className="font-medium">{title}</p>
      {children && <div className="mt-1">{children}</div>}
    </div>
  );
}

function FreshnessNotice({ freshness, now }: { freshness: Freshness; now: number }) {
  if (freshness.state === "never") return <Notice tone="warn" title="Pull requests have not been synchronised yet.">Nothing is listed until synchronisation has run for your repositories. An administrator can check its state in Settings, PRISM Integration.</Notice>;
  if (freshness.state === "partial") return <Notice tone="warn" title="The first synchronisation is still running.">The list and its counts are incomplete until every repository has been read.</Notice>;
  if (freshness.state === "stale") {
    const paused = freshness.repositories.find((r) => r.pausedUntil);
    return (
      <Notice tone="warn" title={`Data may be out of date${freshness.oldestSuccessAt ? `: the least recent repository was refreshed ${timeAgo(freshness.oldestSuccessAt, now)}` : ""}.`}>
        {paused ? "GitHub asked PRISM to wait (rate limit); it resumes automatically." : "Recent changes on GitHub may not show yet."}
      </Notice>
    );
  }
  return null;
}

function Pagination({ basePath, q, tab, page, perPage, total }: { basePath: string; q: string; tab: string; page: number; perPage: number; total: number }) {
  const pages = Math.max(1, Math.ceil(total / perPage));
  if (pages <= 1 || page > pages) return null;
  const href = (p: number) => {
    const s = new URLSearchParams();
    if (q) s.set("q", q);
    if (tab === "closed") s.set("tab", "closed");
    if (p > 1) s.set("page", String(p));
    return s.toString() ? `${basePath}?${s}` : basePath;
  };
  const link = "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500";
  return (
    <nav aria-label="Pagination" className="flex items-center justify-between px-4 py-3 text-sm text-slate-600">
      <span>
        Page {page} of {pages} · {total} pull request{total === 1 ? "" : "s"}
      </span>
      <span className="flex gap-2">
        {page > 1 && <Link className={link} href={href(page - 1)} rel="prev">Previous</Link>}
        {page < pages && <Link className={link} href={href(page + 1)} rel="next">Next</Link>}
      </span>
    </nav>
  );
}

export default function PrList({ result, facets, saved = [], now }: { result: ListResult; facets: Facets; saved?: SavedView[]; now: number }) {
  const basePath = VIEW_PATHS[result.view];
  const q = result.query;
  const tabLink = (tab: "open" | "closed") => {
    const s = new URLSearchParams();
    // A state in the search (state:open, is:merged) wins over the tab, so the OTHER tab's link leaves it out: otherwise clicking it would change nothing.
    const text = tab === result.tab ? result.queryText : withoutState(result.queryText);
    if (text) s.set("q", text);
    if (tab === "closed") s.set("tab", "closed");
    return s.toString() ? `${basePath}?${s}` : basePath;
  };
  const tabCls = (on: boolean) => `flex items-center gap-2 border-b-2 px-3 py-2.5 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${on ? "border-indigo-600 font-medium text-slate-900" : "border-transparent text-slate-600 hover:text-slate-900"}`;
  const noItems = result.items.length === 0;
  const exportHref = `/api/prism/pull-requests/export?${new URLSearchParams({ view: result.view, tab: result.tab, ...(result.queryText ? { q: result.queryText } : {}) })}`;
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">{VIEW_TITLES[result.view]}</h1>
        <p className="mt-1.5 text-base text-slate-500">{SUBTITLE[result.view]}</p>
      </div>

      {!result.hasAccess ? (
        <EmptyState title="No repositories to show yet">PRISM only lists pull requests from repositories an administrator has connected. None are connected so far, so there is nothing to display. Ask your PRISM administrator to add the repositories you work in.</EmptyState>
      ) : (
        <>
          <FreshnessNotice freshness={result.freshness} now={now} />
          <PrToolbar basePath={basePath} q={result.queryText} tab={result.tab} facets={facets} />
          <div className="grid items-start gap-3 sm:grid-cols-2">
            <SavedViews view={result.view} q={result.queryText} tab={result.tab} saved={saved} />
            <SearchHelp />
          </div>
          {q.errors.length > 0 && (
            <Notice tone="warn" title="Part of the search was not understood and was ignored.">
              <ul className="list-disc pl-5">
                {q.errors.map((e, i) => (
                  <li key={i}>{e.token ? <code>{e.token}</code> : null} {e.message}</li>
                ))}
              </ul>
            </Notice>
          )}
          {result.identity?.status === "unlinked" && result.view === "assigned" && (
            // Explicit executor assignments need no GitHub account, so the list stays; only the "author when nobody is set" part cannot apply.
            <Notice tone="warn" title="Your GitHub account is not linked.">Pull requests you authored on GitHub are not included while nobody is set as the executor. {IDENTITY_MESSAGES[result.identity.reason]}</Notice>
          )}
          {result.identity?.status === "unlinked" && result.view !== "assigned" ? (
            <Notice tone="warn" title="Your GitHub account is not linked.">{IDENTITY_MESSAGES[result.identity.reason]}</Notice>
          ) : (
            <section aria-label="Pull requests" className="overflow-hidden rounded-xl bg-white shadow-sm">
              <div className="flex items-center border-b border-slate-200 px-2" role="navigation" aria-label="State">
                <Link href={tabLink("open")} className={tabCls(result.tab === "open")} aria-current={result.tab === "open" ? "page" : undefined}>
                  Open <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">{result.counts.open}</span>
                </Link>
                <Link href={tabLink("closed")} className={tabCls(result.tab === "closed")} aria-current={result.tab === "closed" ? "page" : undefined}>
                  Closed <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">{result.counts.closed}</span>
                </Link>
                {result.total > 0 && (
                  <a href={exportHref} download className="ml-auto rounded px-2 py-1 text-sm text-indigo-700 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
                    Export CSV{result.total > MAX_EXPORT_ROWS ? ` (first ${MAX_EXPORT_ROWS.toLocaleString("en-US")})` : ""}
                  </a>
                )}
              </div>
              {noItems && result.total > 0 ? (
                <p className="px-4 py-10 text-center text-sm text-slate-500">
                  There is no page {result.page}. <Link href={tabLink(result.tab)} className="text-indigo-700 hover:underline">Go to the first page</Link>
                </p>
              ) : noItems ? (
                <p className="px-4 py-10 text-center text-sm text-slate-500">
                  {result.queryText || result.counts.open + result.counts.closed > 0 ? "No pull requests match this search." : result.freshness.state === "none" || result.freshness.state === "fresh" ? "There are no pull requests in your repositories yet." : "No pull requests to show yet."}
                </p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {result.items.map((item) => (
                    <PrRow key={item.id} item={item} view={result.view} now={now} />
                  ))}
                </ul>
              )}
              <Pagination basePath={basePath} q={result.queryText} tab={result.tab} page={result.page} perPage={result.perPage} total={result.total} />
            </section>
          )}
          {result.view === "review-requests" && result.teamRequested.length > 0 && result.identity?.status === "linked" && (
            <section aria-label="Requested from a team" className="overflow-hidden rounded-xl bg-white shadow-sm">
              <h2 className="border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-800">Requested from a team</h2>
              <p className="px-4 pt-3 text-xs text-slate-500">These open pull requests ask a team for review. PRISM cannot tell which teams you belong to, so they are listed apart rather than counted as yours. The search applies to them too.</p>
              <ul className="divide-y divide-slate-100">
                {result.teamRequested.map((item) => (
                  <PrRow key={item.id} item={item} view={result.view} now={now} />
                ))}
              </ul>
              {result.teamRequestedMore && <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500">Only the first {result.teamRequested.length} are shown. Narrow the search to see others.</p>}
            </section>
          )}
        </>
      )}
    </div>
  );
}
