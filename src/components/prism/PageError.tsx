"use client";

/** What an error.tsx shows. It says nothing about why (no names, no query text, no error text): only that it failed and how to retry. `retry` loads the page's data again; Next's `reset` would only draw the same failure. */
export default function PageError({ title, retry }: { title: string; retry: () => void }) {
  return (
    <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-900">
      <p className="font-medium">{title}</p>
      <p className="mt-1">This is a problem on our side, not with your access. Try again in a moment.</p>
      <button type="button" onClick={() => retry()} className="mt-3 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-sm text-red-900 hover:bg-red-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500">
        Try again
      </button>
    </div>
  );
}
