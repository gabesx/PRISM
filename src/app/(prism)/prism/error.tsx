"use client";

/** A page-level failure. It says nothing about why (no repository names, no query text, no error text): only that it failed and how to retry. */
export default function PrismError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-900">
      <p className="font-medium">Pull requests could not be loaded.</p>
      <p className="mt-1">This is a problem on our side, not with your access. Try again in a moment.</p>
      <button type="button" onClick={reset} className="mt-3 rounded-lg border border-red-300 bg-white px-3 py-1.5 text-sm text-red-900 hover:bg-red-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500">
        Try again
      </button>
    </div>
  );
}
