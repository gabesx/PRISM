"use client";

/** A failure of the GitHub Docs page. It says nothing about why (no repository or document names, no error text). `retry` loads the page again; `reset` would not. */
export default function DocsError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="p-4 sm:p-6 lg:px-10 lg:py-8">
      <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-900">
        <p className="font-medium">GitHub Docs could not be loaded.</p>
        <p className="mt-1">This is a problem on our side, not with your access. Try again in a moment.</p>
        <button type="button" onClick={() => retry()} className="mt-3 rounded-lg border border-red-300 bg-white px-3 py-1.5 text-sm text-red-900 hover:bg-red-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500">
          Try again
        </button>
      </div>
    </div>
  );
}
