import { MessageSquareText } from "lucide-react";
import type { NotesView, NoteThread, NoteView } from "@/lib/prism/pulls/notes";
import { markMentions } from "@/lib/prism/pulls/mentions";
import Markdown from "../../Markdown";
import { timeAgo } from "../format";
import { NoteActions, NoteForm } from "./NoteForm";

// Comments and replies kept only in this dashboard, tied to this pull request. Nothing here is read from or sent to GitHub.

function Note({ pullRequestId, n, canComment, isReply, now }: { pullRequestId: number; n: NoteView; canComment: boolean; isReply: boolean; now: number }) {
  return (
    <div id={`note-${n.id}`} className="scroll-mt-20 text-sm">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-medium text-slate-900">{n.author?.name ?? "A former user"}</span>
        <time dateTime={n.createdAt} title={new Date(n.createdAt).toUTCString()} className="text-xs text-slate-500">
          {timeAgo(n.createdAt, now)}
        </time>
        {n.editedAt && !n.deleted && <span className="text-xs text-slate-500">(edited)</span>}
      </p>
      {n.deleted || n.body === null ? (
        <p className="mt-1 italic text-slate-500">This comment was deleted.</p>
      ) : (
        <>
          <div className="mt-1">
            <Markdown>{markMentions(n.body, n.mentions)}</Markdown>
          </div>
          <NoteActions pullRequestId={pullRequestId} noteId={n.id} parentId={n.parentId} body={n.body} canReply={canComment && !isReply} canEdit={canComment && n.mine} canDelete={n.mine} />
        </>
      )}
    </div>
  );
}

function Where({ n, headSha }: { n: NoteView; headSha: string | null }) {
  if (!n.location) return null;
  const earlier = n.location.commitSha !== null && headSha !== null && n.location.commitSha !== headSha;
  return (
    <p className="mb-1 break-all font-mono text-xs text-slate-600">
      {n.location.path}:{n.location.line} <span className="font-sans text-slate-500">({n.location.side === "L" ? "old" : "new"} side)</span>
      {earlier && <span className="ml-2 font-sans text-amber-800">written on an earlier commit ({n.location.commitSha!.slice(0, 7)}): the line may have moved</span>}
    </p>
  );
}

/** One comment with its replies. Used under a diff line (Files changed), and in the list on the Conversation tab (`showLocation` names the file and line). */
export function NoteThreadCard({ pullRequestId, thread: t, canComment, now, headSha, showLocation = false }: { pullRequestId: number; thread: NoteThread; canComment: boolean; now: number; headSha: string | null; showLocation?: boolean }) {
  return (
    <div className="space-y-3">
      {showLocation && <Where n={t} headSha={headSha} />}
      <Note pullRequestId={pullRequestId} n={t} canComment={canComment} isReply={false} now={now} />
      {t.replies.length > 0 && (
        <div className="ml-3 space-y-3 border-l-2 border-slate-200 pl-4">
          {t.replies.map((r) => (
            <Note key={r.id} pullRequestId={pullRequestId} n={r} canComment={canComment} isReply now={now} />
          ))}
        </div>
      )}
    </div>
  );
}

export default function DashboardNotes({ pullRequestId, notes, now }: { pullRequestId: number; notes: NotesView; now: number }) {
  return (
    <section aria-labelledby="dashboard-comments" className="rounded-xl border border-slate-200 bg-white">
      <div className="border-b border-slate-200 px-4 py-3">
        <h2 id="dashboard-comments" className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <MessageSquareText size={16} aria-hidden="true" />
          Dashboard comments
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">{notes.total}</span>
        </h2>
        <p className="mt-0.5 text-xs text-slate-500">Only visible in this dashboard, to people who can open this pull request. Nothing here is sent to GitHub.</p>
      </div>
      <div className="space-y-4 px-4 py-4">
        {notes.threads.length === 0 && <p className="text-sm text-slate-500">No comments yet.</p>}
        {notes.threads.map((t) => (
          <NoteThreadCard key={t.id} pullRequestId={pullRequestId} thread={t} canComment={notes.canComment} now={now} headSha={notes.headSha} showLocation />
        ))}
        {notes.canComment ? (
          <div className="border-t border-slate-200 pt-4">
            <NoteForm pullRequestId={pullRequestId} label="Add a comment…" submitLabel="Comment" />
          </div>
        ) : (
          <p className="border-t border-slate-200 pt-3 text-xs text-slate-500">You can read these comments. Commenting needs the comment permission and commenter access to this repository.</p>
        )}
      </div>
    </section>
  );
}
