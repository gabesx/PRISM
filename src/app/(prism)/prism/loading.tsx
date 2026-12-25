/** Shown while a page under /prism loads, whichever it is (a folder with a loading.tsx of its own shows that instead): a skeleton, no data. */
export default function Loading() {
  return (
    <div role="status" className="space-y-4">
      <span className="sr-only">Loading…</span>
      <div className="h-7 w-56 animate-pulse rounded bg-slate-200" />
      <div className="h-10 animate-pulse rounded-lg bg-slate-200" />
      <div className="h-80 animate-pulse rounded-xl bg-slate-100" />
    </div>
  );
}
