import { History } from "lucide-react";
import { GITHUB_WEB_URL } from "@/lib/prism/constants";
import type { LastCommit } from "@/lib/prism/docs/github";
import { currentTime, timeAgo } from "@/components/prism/pulls/format";

/** "Last changed 3 days ago by @someone: message (abc1234)", from the newest commit that touched the file. Links go to github.com. */
export default function DocMeta({ commit, repo }: { commit: LastCommit; repo: string }) {
  const when = timeAgo(commit.date, currentTime());
  const who = commit.authorLogin ? <a href={`${GITHUB_WEB_URL}/${commit.authorLogin}`} target="_blank" rel="noopener noreferrer" className="font-medium text-slate-700 hover:underline">@{commit.authorLogin}</a> : <span className="font-medium text-slate-700">{commit.authorName ?? "someone"}</span>;
  return (
    <p className="mb-4 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 border-b border-slate-100 pb-3 text-xs text-slate-500">
      <History size={13} aria-hidden="true" className="shrink-0 text-slate-400" />
      <span>Last changed{when ? <> <time dateTime={commit.date ?? undefined} title={commit.date ?? undefined}>{when}</time></> : null} by</span>
      {who}
      {commit.message && <span className="min-w-0 truncate">&middot; {commit.message}</span>}
      <a href={`${GITHUB_WEB_URL}/${repo}/commit/${commit.sha}`} target="_blank" rel="noopener noreferrer" className="font-mono text-[0.6875rem] text-indigo-700 hover:underline">{commit.sha.slice(0, 7)}</a>
    </p>
  );
}
