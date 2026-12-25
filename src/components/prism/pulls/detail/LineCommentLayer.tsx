"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { NoteForm } from "./NoteForm";

type Open = { path: string; line: number; side: "L" | "R"; headSha: string | null; cell: HTMLTableCellElement };

/**
 * Makes the "+" buttons in a diff's gutter work, GitHub style: click one and a comment box opens in a row right under that line (after any comments already
 * there). The diff itself stays server-rendered and light: the buttons are plain buttons carrying `data-add-comment`, `data-line` and `data-side`, and this
 * one component per file listens for clicks on them, so no per-line client component is shipped. The box is a dashboard-only comment: nothing goes to GitHub.
 */
export default function LineCommentLayer({ pullRequestId, path, headSha, columns, children }: { pullRequestId: number; path: string; headSha: string | null; columns: number; children: React.ReactNode }) {
  const [open, setOpen] = useState<Open | null>(null);
  const rowRef = useRef<HTMLTableRowElement | null>(null);

  const close = useCallback(() => {
    rowRef.current?.remove();
    rowRef.current = null;
    setOpen(null);
  }, []);

  // Never leave a stray row behind if the page is re-rendered or this component goes away.
  useEffect(() => () => rowRef.current?.remove(), []);

  function onClick(e: React.MouseEvent<HTMLDivElement>) {
    const btn = (e.target as Element).closest<HTMLButtonElement>("button[data-add-comment]");
    if (!btn) return;
    const line = Number(btn.dataset.line);
    const side = btn.dataset.side === "L" ? "L" : "R";
    const tr = btn.closest("tr");
    if (!tr || !Number.isInteger(line) || line < 1) return;
    close();
    // Insert after the line's own row and the comment rows already hanging under it, so the box comes last, as on GitHub.
    let after: Element = tr;
    while (after.nextElementSibling?.hasAttribute("data-line-comments")) after = after.nextElementSibling;
    const row = document.createElement("tr");
    row.setAttribute("data-comment-composer", "");
    const cell = document.createElement("td");
    cell.colSpan = columns;
    cell.className = "bg-slate-50 px-4 py-3 font-sans";
    row.appendChild(cell);
    after.after(row);
    rowRef.current = row;
    setOpen({ path, line, side, headSha, cell }); // the commit shown when the box was opened, even if the page refreshes meanwhile
  }

  return (
    <div onClick={onClick}>
      {children}
      {open &&
        createPortal(
          <div className="max-w-3xl rounded-lg border border-slate-200 bg-white p-3">
            <p className="mb-2 text-xs text-slate-600">
              Comment on {open.side === "L" ? "old" : "new"} line {open.line} · only in this dashboard, not sent to GitHub
            </p>
            <NoteForm pullRequestId={pullRequestId} location={{ path: open.path, line: open.line, side: open.side, commitSha: open.headSha }} label={`Comment on line ${open.line}…`} submitLabel="Comment" onDone={close} />
          </div>,
          open.cell
        )}
    </div>
  );
}
