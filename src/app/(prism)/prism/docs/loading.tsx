/** Shown while GitHub Docs loads: the shape of the reading workspace, no data. */
export default function Loading() {
  return (
    <div role="status" aria-label="Loading GitHub Docs" className="flex min-h-[28rem] flex-col border-t border-slate-200 bg-white lg:h-screen">
      <div className="h-12 shrink-0 border-b border-slate-200 bg-slate-50" />
      <div className="flex flex-1">
        <div className="hidden w-72 shrink-0 space-y-2 border-r border-slate-200 bg-slate-50 p-3 lg:block">
          {[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="h-7 animate-pulse rounded-lg bg-slate-200" />)}
        </div>
        <div className="mx-auto w-full max-w-[780px] space-y-4 px-5 py-7">
          <div className="h-8 w-2/3 animate-pulse rounded bg-slate-200" />
          {[0, 1, 2, 3].map((i) => <div key={i} className="h-4 animate-pulse rounded bg-slate-100" />)}
        </div>
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}
