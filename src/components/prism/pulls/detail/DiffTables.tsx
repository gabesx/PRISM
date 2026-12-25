import hljs from "highlight.js/lib/common";
import { toSplitRows, type DiffLine, type Placement } from "@/lib/prism/pulls/diff";
import { lineKey, type NotePlacement } from "@/lib/prism/pulls/noteLines";
import type { NoteThread } from "@/lib/prism/pulls/notes";
import { ThreadComments } from "./ConversationView";
import { NoteThreadCard } from "./DashboardNotes";

// One file's diff as a table, unified or side by side, with the review threads and dashboard comments under the lines they belong to.

/** highlight.js output is escaped HTML (spans around the original text), safe to inject; very long lines and unknown languages are shown as plain text. */
function Code({ text, lang }: { text: string; lang: string | null }) {
  if (lang && text.length > 0 && text.length <= 600 && hljs.getLanguage(lang)) {
    const html = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
    return <span className="hljs" dangerouslySetInnerHTML={{ __html: html }} />;
  }
  return <>{text}</>;
}

const ROW = { add: "bg-emerald-50", del: "bg-red-50", ctx: "", hunk: "bg-sky-50 text-sky-800", note: "text-slate-500 italic" } as const;
const MARK = { add: "+", del: "-", ctx: " ", hunk: "", note: "" } as const;
const NUM = "relative w-12 select-none px-2 text-right align-top text-xs text-slate-500";

export type NoteCtx = { id: number; place: NotePlacement; canAdd: boolean; headSha: string | null; canComment: boolean };

/** The gutter "+" that opens the comment box under this line. Plain markup: LineCommentLayer listens for clicks on it. Visible on hover or keyboard focus. */
function AddButton({ line, side }: { line: number; side: "L" | "R" }) {
  return (
    <button type="button" data-add-comment="" data-line={line} data-side={side} aria-label={`Add a dashboard comment on ${side === "L" ? "old" : "new"} line ${line}`}
      className="absolute left-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded bg-[#4f46e5] text-[0.6875rem] font-bold leading-none text-white opacity-0 group-hover:opacity-100 focus:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
      +
    </button>
  );
}

/** The dashboard comments hanging under a line (or two lines, side by side). The data attribute lets the comment box be placed after them. */
function NoteRows({ threads, ctx, now, cols }: { threads: NoteThread[]; ctx: NoteCtx; now: number; cols: number }) {
  return (
    <tr data-line-comments="">
      <td colSpan={cols} className="bg-white px-4 py-3 font-sans">
        <div className="max-w-3xl space-y-4 rounded-lg border border-indigo-100 bg-indigo-50/40 p-3">
          <p className="text-xs text-slate-500">Dashboard {threads.length === 1 ? "comment" : "comments"} · only visible here, not on GitHub</p>
          {threads.map((t) => <NoteThreadCard key={t.id} pullRequestId={ctx.id} thread={t} canComment={ctx.canComment} now={now} headSha={ctx.headSha} />)}
        </div>
      </td>
    </tr>
  );
}

function Threads({ placed, now, cols }: { placed: Placement["byLine"] extends Map<number, infer T> ? T : never; now: number; cols: number }) {
  return (
    <tr data-line-comments="">
      <td colSpan={cols} className="bg-slate-50 px-4 py-3">
        <div className="space-y-2">
          {placed.map((t) => (
            <section key={t.rootId} aria-label={`Review thread on line ${t.location.line ?? ""}`} className="overflow-hidden rounded-lg border border-slate-200 bg-white">
              {t.location.startLine && t.location.line && t.location.startLine !== t.location.line ? <p className="border-b border-slate-100 px-4 py-1.5 text-xs text-slate-500">Lines {t.location.startLine}–{t.location.line}</p> : null}
              <ThreadComments thread={t} now={now} />
            </section>
          ))}
        </div>
      </td>
    </tr>
  );
}

function lineId(anchor: string, l: DiffLine): string | undefined {
  if (l.kind === "del" && l.oldNo !== null) return `${anchor}L${l.oldNo}`;
  if (l.newNo !== null) return `${anchor}R${l.newNo}`;
  return undefined;
}

/** The row's id is its new number when it has one. A comment on the OLD side links to the old number, which then needs an id of its own, on its cell. */
const oldId = (anchor: string, l: DiffLine): string | undefined => (l.oldNo !== null ? `${anchor}L${l.oldNo}` : undefined);

export function Unified({ anchor, lines, placement, lang, now, notes }: { anchor: string; lines: DiffLine[]; placement: Placement; lang: string | null; now: number; notes: NoteCtx }) {
  return (
    <table className="w-full table-fixed border-collapse font-mono text-xs leading-5">
      <caption className="sr-only">Unified diff</caption>
      <colgroup><col className="w-12" /><col className="w-12" /><col /></colgroup>
      <tbody>
        {lines.map((l, i) => (
          <FragmentRows key={i}>
            <tr id={lineId(anchor, l)} className={`group ${ROW[l.kind]}`}>
              {l.kind === "hunk" || l.kind === "note" ? (
                <td colSpan={3} className="px-3 py-0.5 whitespace-pre-wrap break-all">{l.text}</td>
              ) : (
                <>
                  <td id={l.kind === "ctx" ? oldId(anchor, l) : undefined} className={NUM} aria-label={l.oldNo !== null ? `old line ${l.oldNo}` : undefined}>{notes.canAdd && l.kind === "del" && l.oldNo !== null && <AddButton line={l.oldNo} side="L" />}{l.oldNo ?? ""}</td>
                  <td className={NUM} aria-label={l.newNo !== null ? `new line ${l.newNo}` : undefined}>{notes.canAdd && l.kind !== "del" && l.newNo !== null && <AddButton line={l.newNo} side="R" />}{l.newNo ?? ""}</td>
                  <td className="whitespace-pre-wrap break-all px-3">
                    <span className="select-none text-slate-500" aria-hidden="true">{MARK[l.kind]}</span>
                    <span className="sr-only">{l.kind === "add" ? "added: " : l.kind === "del" ? "removed: " : ""}</span>
                    <Code text={l.text} lang={lang} />
                  </td>
                </>
              )}
            </tr>
            {placement.byLine.get(i) && <Threads placed={placement.byLine.get(i)!} now={now} cols={3} />}
            {(() => {
              const key = lineKey(l);
              const here = key ? notes.place.byKey.get(key) : undefined;
              return here ? <NoteRows threads={here} ctx={notes} now={now} cols={3} /> : null;
            })()}
          </FragmentRows>
        ))}
      </tbody>
    </table>
  );
}

export function Split({ anchor, lines, placement, lang, now, notes }: { anchor: string; lines: DiffLine[]; placement: Placement; lang: string | null; now: number; notes: NoteCtx }) {
  const rows = toSplitRows(lines);
  const cell = (l: DiffLine | null, side: "L" | "R", id?: string) => {
    if (!l) return [<td key="n" className={`${NUM} bg-slate-50`} />, <td key="c" className="bg-slate-50" />];
    const no = side === "L" ? l.oldNo : l.newNo;
    const tone = l.kind === "add" ? ROW.add : l.kind === "del" ? ROW.del : "";
    // The button goes on a removed line (old side) and on an added or unchanged line (new side); an unchanged line shows on both sides, so only its new side gets one.
    const add = notes.canAdd && no !== null && ((side === "L" && l.kind === "del") || (side === "R" && l.kind !== "del"));
    return [
      <td key="n" id={id} className={`${NUM} ${tone}`}>{add && <AddButton line={no!} side={side} />}{no ?? ""}</td>,
      <td key="c" className={`whitespace-pre-wrap break-all px-2 ${tone}`}><span className="sr-only">{l.kind === "add" ? "added: " : l.kind === "del" ? "removed: " : ""}</span><Code text={l.text} lang={lang} /></td>,
    ];
  };
  return (
    <table className="w-full table-fixed border-collapse font-mono text-xs leading-5">
      <caption className="sr-only">Side-by-side diff: removed lines on the left, added lines on the right</caption>
      <colgroup><col className="w-12" /><col /><col className="w-12" /><col /></colgroup>
      <tbody>
        {rows.map((r, i) => (
          <FragmentRows key={i}>
            {r.hunk || r.note ? (
              <tr className={ROW[r.hunk ? "hunk" : "note"]}><td colSpan={4} className="px-3 py-0.5 whitespace-pre-wrap break-all">{(r.hunk ?? r.note)!.text}</td></tr>
            ) : (
              <tr className="group" id={r.right ? lineId(anchor, r.right) : r.left ? lineId(anchor, r.left) : undefined}>
                {cell(r.left, "L", r.left && r.right ? oldId(anchor, r.left) : undefined)}
                {cell(r.right, "R")}
              </tr>
            )}
            {(() => {
              const here = [...(r.leftIndex !== null ? placement.byLine.get(r.leftIndex) ?? [] : []), ...(r.rightIndex !== null && r.rightIndex !== r.leftIndex ? placement.byLine.get(r.rightIndex) ?? [] : [])];
              return here.length > 0 ? <Threads placed={here} now={now} cols={4} /> : null;
            })()}
            {(() => {
              const keys = [r.left && r.left.kind === "del" ? lineKey(r.left) : null, r.right ? lineKey(r.right) : null].filter((k): k is string => k !== null);
              const mine = keys.flatMap((k) => notes.place.byKey.get(k) ?? []);
              return mine.length > 0 ? <NoteRows threads={mine} ctx={notes} now={now} cols={4} /> : null;
            })()}
          </FragmentRows>
        ))}
      </tbody>
    </table>
  );
}

function FragmentRows({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
