import { FileText, Folder } from "lucide-react";
import type { TreeNode } from "@/lib/prism/pulls/diff";

/** The changed files as a directory tree; each file links to its section on the page. */
export default function FileTree({ nodes }: { nodes: TreeNode[] }) {
  return (
    <ul className="space-y-0.5 text-sm">
      {nodes.map((n) =>
        n.file ? (
          <li key={n.path}>
            <a href={`#${n.file.anchor}`} className="flex items-center gap-1.5 rounded px-1.5 py-0.5 text-slate-700 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
              <FileText size={14} aria-hidden="true" className="shrink-0 text-slate-400" />
              <span className="min-w-0 break-all">{n.name}</span>
            </a>
          </li>
        ) : (
          <li key={n.path}>
            <details open>
              <summary className="flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 text-slate-600 hover:bg-slate-100">
                <Folder size={14} aria-hidden="true" className="shrink-0 text-slate-400" />
                <span className="break-all">{n.name}</span>
              </summary>
              <div className="ml-3 border-l border-slate-200 pl-1.5">
                <FileTree nodes={n.children} />
              </div>
            </details>
          </li>
        )
      )}
    </ul>
  );
}
