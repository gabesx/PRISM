/** Shown while a list loads: a skeleton, no data. */
export default function Loading() {
  return (
    <div role="status" aria-label="Loading pull requests" className="space-y-4">
      <div className="h-7 w-56 animate-pulse rounded bg-slate-200" />
      <div className="h-10 animate-pulse rounded-lg bg-slate-200" />
      <div className="space-y-px overflow-hidden rounded-xl bg-white shadow-sm">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="h-16 animate-pulse bg-slate-100" />
        ))}
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}
