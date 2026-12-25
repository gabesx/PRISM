import { Bot, CheckCircle2, FileCode, MessageSquare, XCircle } from "lucide-react";
import type { Author, ReviewEvent, Thread, ThreadComment, TimelineEvent } from "@/lib/prism/pulls/conversation";
import { filesHref } from "@/lib/prism/pulls/links";
import Markdown from "../../Markdown";
import { timeAgo } from "@/lib/prism/time";

// The conversation, in GitHub's order, read-only: there is no comment box, no reply, edit, delete, approve or resolve control here, because nothing in it can be
// sent to GitHub. Comments that live only in this dashboard are a separate section (DashboardNotes).

const REVIEW_TEXT: Record<string, { verb: string; tone: string }> = {
  APPROVED: { verb: "approved these changes", tone: "text-emerald-700" },
  CHANGES_REQUESTED: { verb: "requested changes", tone: "text-red-700" },
  COMMENTED: { verb: "reviewed", tone: "text-slate-600" },
  DISMISSED: { verb: "had a review dismissed", tone: "text-slate-500" },
};

function Who({ author }: { author: Author }) {
  return (
    <span className="font-medium text-slate-900">
      {author.login ?? "A deleted account"}
      {author.isBot && (
        <span className="ml-1.5 inline-flex items-center gap-0.5 rounded bg-slate-100 px-1 py-0.5 align-middle text-[0.625rem] font-medium uppercase tracking-wide text-slate-600">
          <Bot size={10} aria-hidden="true" />
          bot
        </span>
      )}
    </span>
  );
}

function Stamp({ at, now }: { at: string; now: number }) {
  return (
    <time dateTime={at} title={new Date(at).toUTCString()} className="text-slate-500">
      {timeAgo(at, now)}
    </time>
  );
}

function Card({ children, label }: { children: React.ReactNode; label: string }) {
  return (
    <article aria-label={label} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      {children}
    </article>
  );
}

function CommentBody({ c }: { c: ThreadComment }) {
  if (c.deleted) return <p className="px-4 py-3 text-sm italic text-slate-500">This comment was deleted on GitHub.</p>;
  return c.body ? <div className="px-4 py-3"><Markdown>{c.body}</Markdown></div> : <p className="px-4 py-3 text-sm italic text-slate-500">No text.</p>;
}

function LocationLine({ id, thread, from }: { id: number; thread: Thread; from: string | null }) {
  const loc = thread.location;
  const href = filesHref(id, loc, from);
  const where = loc.path ? `${loc.path}${loc.line ? `:${loc.line}` : loc.originalLine ? `:${loc.originalLine}` : ""}` : "an unknown file";
  const inner = (
    <>
      <FileCode size={14} aria-hidden="true" />
      <span className="font-mono text-xs">{where}</span>
    </>
  );
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2 text-sm text-slate-700">
      {href ? <a href={href} className="inline-flex items-center gap-1.5 text-indigo-700 hover:underline">{inner}</a> : <span className="inline-flex items-center gap-1.5">{inner}</span>}
      {loc.outdated && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900">Outdated: this line has changed since the comment</span>}
      {loc.startLine && loc.line && loc.startLine !== loc.line ? <span className="text-xs text-slate-500">lines {loc.startLine}–{loc.line}</span> : null}
      {loc.side === "LEFT" && <span className="text-xs text-slate-500">on the removed side</span>}
    </div>
  );
}

/** The comments of one thread, in order (shared with the Files changed tab, which shows them under the line they belong to). */
export function ThreadComments({ thread, now }: { thread: Thread; now: number }) {
  return (
    <ul className="divide-y divide-slate-100">
      {thread.comments.map((c) => (
        <li key={c.githubId} className="pl-0">
          <div className="flex flex-wrap items-center gap-2 px-4 pt-3 text-sm">
            <Who author={c.author} />
            <span className="text-slate-500">{c.githubId === thread.rootId ? "commented" : "replied"}</span>
            <Stamp at={c.createdAt} now={now} />
          </div>
          <CommentBody c={c} />
        </li>
      ))}
    </ul>
  );
}

function ThreadView({ id, thread, from, now }: { id: number; thread: Thread; from: string | null; now: number }) {
  return (
    <section aria-label={`Review thread on ${thread.location.path ?? "a file"}`} className="overflow-hidden rounded-lg border border-slate-200">
      <LocationLine id={id} thread={thread} from={from} />
      {thread.diffHunk && thread.comments[0] && !thread.comments[0].deleted && (
        <pre className="max-h-40 overflow-auto border-b border-slate-200 bg-white px-4 py-2 font-mono text-xs text-slate-700">{thread.diffHunk.split("\n").slice(-6).join("\n")}</pre>
      )}
      <ThreadComments thread={thread} now={now} />
    </section>
  );
}

function ReviewView({ id, review, threads, at, from, now }: { id: number; review: ReviewEvent; threads: Thread[]; at: string; from: string | null; now: number }) {
  const t = REVIEW_TEXT[review.state] ?? REVIEW_TEXT.COMMENTED;
  const Icon = review.state === "APPROVED" ? CheckCircle2 : review.state === "CHANGES_REQUESTED" ? XCircle : MessageSquare;
  return (
    <Card label={`Review by ${review.author.login ?? "a deleted account"}`}>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-sm">
        <Icon size={16} aria-hidden="true" className={t.tone} />
        <Who author={review.author} />
        <span className={t.tone}>{t.verb}</span>
        <Stamp at={at} now={now} />
        {review.commitSha && <span className="font-mono text-xs text-slate-500">on {review.commitSha.slice(0, 7)}</span>}
      </div>
      {review.body && <div className="px-4 py-3"><Markdown>{review.body}</Markdown></div>}
      {threads.length > 0 && (
        <div className="space-y-3 px-4 pb-4 pt-2">
          {threads.map((th) => (
            <ThreadView key={th.rootId} id={id} thread={th} from={from} now={now} />
          ))}
        </div>
      )}
    </Card>
  );
}

export default function ConversationView({ id, events, synced, from, now }: { id: number; events: TimelineEvent[]; synced: boolean; from: string | null; now: number }) {
  return (
    <div className="space-y-4">
      {!synced && (
        <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          The comments and reviews of this pull request have not been read from GitHub yet. Only the description is shown until synchronisation reaches it.
        </p>
      )}
      {events.map((e, i) => {
        if (e.type === "description")
          return (
            <Card key={`d${i}`} label="Description">
              <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-sm">
                <Who author={e.author} />
                <span className="text-slate-500">opened this pull request</span>
                <Stamp at={e.at} now={now} />
              </div>
              {e.body ? <div className="px-4 py-3"><Markdown>{e.body}</Markdown></div> : <p className="px-4 py-3 text-sm italic text-slate-500">No description provided.</p>}
            </Card>
          );
        if (e.type === "comment")
          return (
            <Card key={`c${e.comment.githubId}`} label={`Comment by ${e.comment.author.login ?? "a deleted account"}`}>
              <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-sm">
                <Who author={e.comment.author} />
                <span className="text-slate-500">commented</span>
                <Stamp at={e.at} now={now} />
              </div>
              <CommentBody c={e.comment} />
            </Card>
          );
        if (e.type === "review") return <ReviewView key={`r${e.review.githubId}`} id={id} review={e.review} threads={e.threads} at={e.at} from={from} now={now} />;
        return (
          <Card key={`t${e.thread.rootId}`} label="Inline comments">
            <div className="p-4">
              <ThreadView id={id} thread={e.thread} from={from} now={now} />
            </div>
          </Card>
        );
      })}
      <p className="text-xs text-slate-500">This shows the description, comments and reviews. Other GitHub timeline events (label and assignee changes, pushes, merges) are not synchronised and are not shown.</p>
    </div>
  );
}
