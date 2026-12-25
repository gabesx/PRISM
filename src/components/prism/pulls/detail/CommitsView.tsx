import { ExternalLink } from "lucide-react";
import type { CommitsResult } from "@/lib/prism/pulls/detail";
import { timeAgo } from "@/lib/prism/time";
import FailureNotice from "./FailureNotice";

/** The commits of the pull request, read from GitHub when the tab is opened (they are not stored). */
export default function CommitsView({ result, now }: { result: NonNullable<CommitsResult>; now: number }) {
  if (!result.ok) return <FailureNotice reason={result.reason} what="list commits" />;
  const { items, complete } = result.commits;
  if (items.length === 0) return <p className="rounded-xl bg-white p-6 text-center text-sm text-slate-500 shadow-sm">GitHub lists no commits for this pull request.</p>;
  return (
    <div className="space-y-3">
      <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl bg-white shadow-sm">
        {items.map((c) => (
          <li key={c.sha} className="flex items-start gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-slate-900 break-words">{c.subject || "(no message)"}</p>
              {c.body && <details className="mt-1 text-sm text-slate-600"><summary className="cursor-pointer text-xs text-slate-500">Show full message</summary><pre className="mt-1 whitespace-pre-wrap font-sans">{c.body}</pre></details>}
              <p className="mt-0.5 text-xs text-slate-500">
                {c.authorLogin ?? c.authorName ?? "Unknown author"}
                {c.date ? <> committed <time dateTime={c.date} title={new Date(c.date).toUTCString()}>{timeAgo(c.date, now)}</time></> : null}
              </p>
            </div>
            <a href={c.url} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1 rounded font-mono text-xs text-indigo-700 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" title="Open this commit on GitHub">
              {c.shortSha} <ExternalLink size={12} aria-hidden="true" />
            </a>
          </li>
        ))}
      </ul>
      {!complete && <p className="text-xs text-slate-500">GitHub lists at most 250 commits of a pull request; this is the first 250.</p>}
    </div>
  );
}
