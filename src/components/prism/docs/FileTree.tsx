import Link from "next/link";
import { ChevronRight, File, FileText, Folder } from "lucide-react";
import type { TreeNode } from "@/lib/prism/docs/paths";

// The repository's files as a nested tree. Folders are native <details> (they open and close without a request, and work without script);
// files GitHub Docs can show (Markdown, JSON, YAML, CSV, SQL, pictures, PDFs) are links; every other file is muted and cannot be opened. Which folders start open is decided by the caller (the ancestors of
// the open document and of the chosen folder).

type Props = { nodes: TreeNode[]; activePath: string | null; open: ReadonlySet<string>; href: (path: string) => string; depth?: number };

export default function FileTree({ nodes, activePath, open, href, depth = 0 }: Props) {
  const pad = { paddingLeft: `${8 + depth * 14}px` };
  return (
    <ul role={depth === 0 ? "tree" : "group"} aria-label={depth === 0 ? "Repository files" : undefined} className="space-y-0.5">
      {nodes.map((n) =>
        n.kind === "folder" ? (
          <li key={n.path} role="treeitem" aria-selected={false} aria-expanded={open.has(n.path)}>
            <details open={open.has(n.path)} className="group/folder">
              <summary style={pad} className="flex cursor-pointer list-none items-center gap-1.5 rounded-lg py-1.5 pr-2 text-xs font-medium text-slate-700 hover:bg-slate-200/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 [&::-webkit-details-marker]:hidden">
                <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-slate-400 transition-transform group-open/folder:rotate-90" />
                <Folder size={15} aria-hidden="true" className="shrink-0 text-indigo-500/80" />
                <span className="truncate">{n.name}</span>
              </summary>
              <FileTree nodes={n.children} activePath={activePath} open={open} href={href} depth={depth + 1} />
            </details>
          </li>
        ) : n.openable ? (
          <li key={n.path} role="none">
            <Link role="treeitem" href={href(n.path)} aria-current={activePath === n.path ? "page" : undefined} aria-selected={activePath === n.path} style={{ paddingLeft: `${26 + depth * 14}px` }} className={`flex items-center gap-2 rounded-lg py-1.5 pr-2 text-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${activePath === n.path ? "bg-indigo-50 font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-200/80" : "font-medium text-slate-700 hover:bg-slate-200/50"}`}>
              <FileText size={14} aria-hidden="true" className={`shrink-0 ${activePath === n.path ? "text-indigo-600" : "text-slate-400"}`} />
              <span className="truncate">{n.name}</span>
            </Link>
          </li>
        ) : (
          <li key={n.path} role="treeitem" aria-selected={false} aria-disabled="true" title="This file type cannot be opened" style={{ paddingLeft: `${26 + depth * 14}px` }} className="flex cursor-not-allowed select-none items-center gap-2 py-1.5 pr-2 text-xs text-slate-400">
            <File size={14} aria-hidden="true" className="shrink-0 text-slate-300" />
            <span className="truncate">{n.name}</span>
            <span className="sr-only"> (this file type cannot be opened)</span>
          </li>
        ),
      )}
    </ul>
  );
}
