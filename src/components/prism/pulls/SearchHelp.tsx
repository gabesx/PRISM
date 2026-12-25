import { SEARCH_HELP } from "@/lib/prism/pulls/search";

/** What the search box understands, next to it. Plain HTML, so it needs no script. */
export default function SearchHelp() {
  return (
    <details className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">
      <summary className="cursor-pointer rounded font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">Search help</summary>
      <dl className="mt-3 grid gap-x-4 gap-y-1.5 sm:grid-cols-[max-content_minmax(0,1fr)]">
        {SEARCH_HELP.map((h) => (
          <div key={h.example} className="contents">
            <dt><code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-800">{h.example}</code></dt>
            <dd className="text-xs leading-5 text-slate-600">{h.meaning}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
