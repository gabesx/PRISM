import Link from "next/link";
import { FileCode, FileMinus, FilePlus } from "lucide-react";
import { docHref } from "@/lib/prism/docs/href";
import { fileKind } from "@/lib/prism/docs/paths";
import type { ChangedFile, FilesData } from "@/lib/prism/pulls/detail";
import { buildTree, languageForPath, placeThreads, type NotPlacedReason } from "@/lib/prism/pulls/diff";
import { filesQuery, matchesFile, type FilesParams } from "@/lib/prism/pulls/filesParams";
import { fromForView, viewForFrom } from "@/lib/prism/pulls/http";
import { placeNotes } from "@/lib/prism/pulls/noteLines";
import type { NoteThread, NotesView } from "@/lib/prism/pulls/notes";
import { ThreadComments } from "./ConversationView";
import { NoteThreadCard } from "./DashboardNotes";
import { Split, Unified, type NoteCtx } from "./DiffTables";
import FileTree from "./FileTree";
import LineCommentLayer from "./LineCommentLayer";
import { planRender } from "./renderPlan";

// The Files changed tab: file tree, search and status filter, unified and side-by-side diffs with syntax highlighting, and the review threads under the
// lines they belong to. GitHub's own threads are read-only (no reply, no resolve, no "viewed" checkbox). Dashboard comments, which live only in this dashboard and
// are never sent to GitHub, can be added from a "+" in the gutter by someone who may comment (LineCommentLayer), and are shown under their line.
// Server rendering; the controls are links, one GET form, and (for those who may comment) the gutter buttons.

const STATUS_LABEL: Record<string, string> = { added: "Added", removed: "Deleted", modified: "Modified", renamed: "Renamed", copied: "Copied", changed: "Changed" };
const STATUS_TONE: Record<string, string> = { added: "bg-emerald-100 text-emerald-800", removed: "bg-red-100 text-red-800", modified: "bg-amber-100 text-amber-800", renamed: "bg-sky-100 text-sky-800", copied: "bg-sky-100 text-sky-800", changed: "bg-slate-100 text-slate-700" };
const REASON_TEXT: Record<NotPlacedReason, string> = {
  outdated: "Outdated: the code this comment was made on has changed",
  no_line: "GitHub no longer places this comment on a line",
  not_in_diff: "This line is not part of the diff shown here",
  no_diff: "This file has no text diff to attach the comment to",
};

export default function FilesView({ id, data, params, from, now, notes, docsRepo = null }: { id: number; data: FilesData; params: FilesParams; from: string | null; now: number; notes?: NotesView | null; /** GitHub's id of the repository, when its documents can be opened in GitHub Docs (never for a fork: the files are in another repository) */ docsRepo?: string | null }) {
  const fromValue = fromForView(viewForFrom(from));
  const q = (over: Partial<FilesParams> = {}) => `/prism/pull-requests/${id}/files?${filesQuery(fromValue, params, over)}`;
  const { files, complete } = data.list;
  const shown = files.filter((f) => (params.status === "all" || f.status === params.status) && matchesFile(f.path, f.previousPath, params.q));
  const adds = shown.reduce((s, f) => s + f.additions, 0);
  const dels = shown.reduce((s, f) => s + f.deletions, 0);
  const threadsByPath = new Map<string, FilesData["threads"]>();
  for (const t of data.threads) if (t.location.path) threadsByPath.set(t.location.path, [...(threadsByPath.get(t.location.path) ?? []), t]);
  const plan = planRender(shown, params.show);
  // Threads whose file is not among the files we hold (a file reverted by a later push, one beyond the files read, or a comment without a path) belong to
  // no file section, so they are listed on their own: a review comment is never dropped from this tab. (Filters do not hide them.)
  const known = new Set(files.map((f) => f.path));
  // Dashboard comments on a line, by file. Those on a file that is not in this diff are listed at the bottom, like GitHub's own.
  const located = (notes?.threads ?? []).filter((t) => t.location !== null);
  const notesByPath = new Map<string, NoteThread[]>();
  for (const t of located) notesByPath.set(t.location!.path, [...(notesByPath.get(t.location!.path) ?? []), t]);
  const noteOrphans = located.filter((t) => !known.has(t.location!.path));
  const orphans = data.threads.filter((t) => !t.location.path || !known.has(t.location.path));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-xl bg-white p-3 shadow-sm">
        <form method="get" className="flex flex-wrap items-end gap-2" role="search" aria-label="Filter files">
          <input type="hidden" name="from" value={fromValue} />
          {params.view === "split" && <input type="hidden" name="view" value="split" />}
          {params.show.map((a) => <input key={a} type="hidden" name="show" value={a} />)}
          <label className="text-xs text-slate-600">
            <span className="block">Filter by file name</span>
            <input type="search" name="q" defaultValue={params.q} maxLength={200} className="mt-0.5 w-56 rounded-lg border border-slate-300 px-2 py-1.5 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" />
          </label>
          <label className="text-xs text-slate-600">
            <span className="block">Status</span>
            <select name="status" defaultValue={params.status} className="mt-0.5 rounded-lg border border-slate-300 px-2 py-1.5 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
              <option value="all">All</option>
              {["added", "modified", "removed", "renamed", "copied", "changed"].map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </select>
          </label>
          <button type="submit" className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">Apply</button>
        </form>
        <div role="group" aria-label="Diff layout" className="ml-auto flex overflow-hidden rounded-lg border border-slate-300 text-sm">
          {(["unified", "split"] as const).map((v) => (
            <Link key={v} href={q({ view: v })} aria-current={params.view === v ? "true" : undefined} className={`px-3 py-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${params.view === v ? "bg-indigo-50 font-medium text-indigo-800" : "text-slate-700 hover:bg-slate-50"}`}>
              {v === "unified" ? "Unified" : "Side by side"}
            </Link>
          ))}
        </div>
      </div>

      <p role="status" className="text-sm text-slate-600">
        {shown.length} {shown.length === 1 ? "file" : "files"}
        {shown.length !== files.length ? ` of ${files.length}` : ""}, <span className="text-emerald-700">+{adds}</span> <span className="text-red-700">−{dels}</span>
        {data.cached ? <span className="ml-2 text-xs text-slate-500">(read from GitHub less than 5 minutes ago)</span> : null}
      </p>
      {!complete && <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">This pull request changes more files than PRISM reads (the first {files.length}). The list is incomplete; open the pull request on GitHub for the rest.</p>}

      {files.length === 0 ? (
        <p className="rounded-xl bg-white p-6 text-center text-sm text-slate-500 shadow-sm">GitHub lists no changed files for this pull request.</p>
      ) : shown.length === 0 ? (
        <p className="rounded-xl bg-white p-6 text-center text-sm text-slate-500 shadow-sm">No file matches this filter. <Link className="text-indigo-700 hover:underline" href={q({ q: "", status: "all" })}>Clear the filter</Link></p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <nav aria-label="Changed files" className="max-h-[70vh] overflow-auto rounded-xl bg-white p-2 shadow-sm lg:sticky lg:top-4 lg:self-start">
            <FileTree nodes={buildTree(shown)} />
          </nav>
          <div className="min-w-0 space-y-4">
            {shown.map((f) => {
              const { parsed, lineCount, withheld } = plan.get(f.anchor)!;
              const body = parsed && !withheld ? parsed : null;
              const threads = threadsByPath.get(f.path) ?? [];
              const placement = body ? placeThreads(body.lines, threads) : placeThreads([], threads);
              const notePlace = placeNotes(body?.lines ?? [], notesByPath.get(f.path) ?? [], data.headSha);
              const canAdd = !!notes?.canComment && !!body && body.lines.length > 0;
              const noteCtx: NoteCtx = { id, place: notePlace, canAdd, headSha: notes?.headSha ?? null, canComment: !!notes?.canComment };
              const diffTable = !body ? null : params.view === "split" ? <Split anchor={f.anchor} lines={body.lines} placement={placement} lang={languageForPath(f.path)} now={now} notes={noteCtx} /> : <Unified anchor={f.anchor} lines={body.lines} placement={placement} lang={languageForPath(f.path)} now={now} notes={noteCtx} />;
              return (
                <FileSection key={f.anchor} file={f} threads={threads.length} docs={docsRepo && data.headSha && f.status !== "removed" && fileKind(f.path) === "markdown" ? docHref(docsRepo, f.path, "", data.headSha) : null}>
                  {body && body.lines.length > 0 && (
                    <div className="overflow-x-auto">
                      {canAdd ? <LineCommentLayer pullRequestId={id} path={f.path} headSha={data.headSha} columns={params.view === "split" ? 4 : 3}>{diffTable}</LineCommentLayer> : diffTable}
                    </div>
                  )}
                  {body?.truncated && <Note>Only the first {lineCount} lines of this diff are shown.</Note>}
                  {body?.malformed && <Note>Part of this diff could not be read and is left out.</Note>}
                  {withheld && (
                    <Note>
                      This diff is large ({lineCount} lines) and is not shown by default.{" "}
                      <Link href={`${q({ show: [...params.show, f.anchor] })}#${f.anchor}`} className="text-indigo-700 hover:underline">Show this diff</Link>
                    </Note>
                  )}
                  {!f.patch && <Note>{noDiffText(f)}</Note>}
                  {notePlace.notPlaced.length > 0 && (
                    <div className="space-y-3 border-t border-slate-200 bg-slate-50 px-4 py-3">
                      <p className="text-xs font-medium text-slate-600">Dashboard comments not shown on a line (the line is not in the diff shown here, or the comment was written on an earlier commit)</p>
                      {notePlace.notPlaced.map((t) => <NoteThreadCard key={t.id} pullRequestId={id} thread={t} canComment={!!notes?.canComment} now={now} headSha={notes?.headSha ?? null} showLocation />)}
                    </div>
                  )}
                  {placement.notPlaced.length > 0 && (
                    <div className="space-y-2 border-t border-slate-200 bg-slate-50 px-4 py-3">
                      <p className="text-xs font-medium text-slate-600">Comments not shown on a line</p>
                      {placement.notPlaced.map(({ thread, reason }) => (
                        <section key={thread.rootId} aria-label="Review thread not placed on a line" className="overflow-hidden rounded-lg border border-slate-200 bg-white">
                          <p className="border-b border-slate-100 px-4 py-1.5 text-xs text-amber-800">
                            {REASON_TEXT[reason]}
                            {thread.location.originalLine ? ` (was line ${thread.location.originalLine})` : ""}
                          </p>
                          <ThreadComments thread={thread} now={now} />
                        </section>
                      ))}
                    </div>
                  )}
                </FileSection>
              );
            })}
          </div>
        </div>
      )}

      {noteOrphans.length > 0 && (
        <section aria-label="Dashboard comments on files that are not in this diff" className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
          <h2 className="text-sm font-medium text-slate-800">Dashboard comments on files that are not in this diff</h2>
          {noteOrphans.map((t) => <NoteThreadCard key={t.id} pullRequestId={id} thread={t} canComment={!!notes?.canComment} now={now} headSha={notes?.headSha ?? null} showLocation />)}
        </section>
      )}

      {orphans.length > 0 && (
        <section aria-label="Comments on files that are not in this diff" className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
          <h2 className="text-sm font-medium text-slate-800">Comments on files that are not in this diff</h2>
          <p className="text-xs text-slate-500">These files are not among the changed files PRISM holds (for example a later commit undid the change, or the file list is incomplete).</p>
          {orphans.map((t) => (
            <section key={t.rootId} aria-label="Review thread on a file not in this diff" className="overflow-hidden rounded-lg border border-slate-200">
              <p className="border-b border-slate-100 bg-slate-50 px-4 py-1.5 font-mono text-xs text-slate-700 break-all">
                {t.location.path ?? "unknown file"}
                {t.location.line ?? t.location.originalLine ? `:${t.location.line ?? t.location.originalLine}` : ""}
                {t.location.outdated ? <span className="ml-2 font-sans text-amber-800">Outdated</span> : null}
              </p>
              <ThreadComments thread={t} now={now} />
            </section>
          ))}
        </section>
      )}
    </div>
  );
}

function noDiffText(f: ChangedFile): string {
  if (f.patchDropped) return "The diff of this file is too large for PRISM to show.";
  if (f.status === "renamed" && f.additions === 0 && f.deletions === 0) return "Renamed without changes.";
  if (f.additions === 0 && f.deletions === 0) return "No content changes (for example a permission change, or an empty file).";
  return "GitHub provides no text diff for this file (a binary file, or a diff too large for GitHub to show).";
}

function Note({ children }: { children: React.ReactNode }) {
  return <p className="px-4 py-3 text-sm text-slate-600">{children}</p>;
}

function FileSection({ file, threads, docs, children }: { file: ChangedFile; threads: number; docs: string | null; children: React.ReactNode }) {
  const Icon = file.status === "added" ? FilePlus : file.status === "removed" ? FileMinus : FileCode;
  return (
    <section id={file.anchor} aria-label={`Changes to ${file.path}`} className="scroll-mt-4 overflow-hidden rounded-xl border border-slate-200 bg-white">
      <header className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2 text-sm">
        <Icon size={16} aria-hidden="true" className="shrink-0 text-slate-500" />
        <span className="min-w-0 break-all font-mono text-xs text-slate-900">
          {file.previousPath && file.previousPath !== file.path ? <>{file.previousPath} <span aria-label="renamed to">→</span> </> : null}
          {file.path}
        </span>
        <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_TONE[file.status]}`}>{STATUS_LABEL[file.status]}</span>
        {docs && <Link href={docs} aria-label={`Open ${file.path} in GitHub Docs`} className="rounded text-xs text-indigo-700 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">Open in GitHub Docs</Link>}
        <span className="ml-auto flex gap-2 text-xs"><span className="text-emerald-700">+{file.additions}</span><span className="text-red-700">−{file.deletions}</span></span>
        {threads > 0 && <span className="text-xs text-slate-500">{threads} {threads === 1 ? "thread" : "threads"}</span>}
      </header>
      {children}
    </section>
  );
}
