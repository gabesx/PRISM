import Link from "next/link";
import type { DocsRepository, RepoTree } from "@/lib/prism/docs/github";
import { docHref } from "@/lib/prism/docs/href";
import { buildTree, nearestVisibleDir, visibleEntries, type DocsTab } from "@/lib/prism/docs/paths";
import BranchPicker from "./BranchPicker";
import DocSearch from "./DocSearch";
import FilesPane from "./FilesPane";
import FileTree from "./FileTree";
import LinkCheck from "./LinkCheck";
import RepoPicker, { type PickerRepo } from "./RepoPicker";

// The left pane: repository, branch, search, link check, and the file tree in its two tabs.

export type DocsFilesProps = {
  repositories: PickerRepo[];
  repository: DocsRepository;
  branch: string;
  /** The branch for links: null on the default branch, so its addresses stay plain. */
  refQuery: string | null;
  tree: RepoTree;
  tab: DocsTab;
  dir: string;
  activePath: string | null;
  /** The document in the address: kept when another branch is chosen. Null when the README is only shown by default. */
  askedPath: string | null;
};

export default function DocsFiles({ repositories, repository, branch, refQuery, tree, tab, dir, activePath, askedPath }: DocsFilesProps) {
  const { entries } = tree;
  const link = (over: { tab?: DocsTab; dir?: string; path?: string }) => {
    const path = over.path ?? activePath;
    const d = over.dir ?? dir;
    const q = new URLSearchParams();
    if ((over.tab ?? tab) === "files") q.set("tab", "files");
    if (d) q.set("dir", d);
    if (refQuery) q.set("ref", refQuery);
    const base = path ? docHref(repository.id, path) : `/prism/docs/${repository.id}`;
    return q.size ? `${base}?${q.toString()}` : base;
  };
  // Folders that start open: the top level, the ancestors of the open document, and the chosen folder with its ancestors.
  const openDirs = new Set<string>();
  for (const base of [activePath ? activePath.slice(0, Math.max(0, activePath.lastIndexOf("/"))) : "", dir]) {
    for (let d = base; d; d = d.includes("/") ? d.slice(0, d.lastIndexOf("/")) : "") openDirs.add(d);
  }
  const nodes = buildTree(visibleEntries(entries, tab));
  for (const n of nodes) if (n.kind === "folder") openDirs.add(n.path); // the top level starts open, so the files are visible at a glance

  return (
    <>
      <div className="space-y-2.5 border-b border-slate-200 bg-white p-3">
        <RepoPicker repositories={repositories} selected={repository.id} />
        <BranchPicker repoId={repository.id} current={branch} defaultBranch={repository.defaultBranch} path={askedPath} />
        <DocSearch repository={{ id: repository.id, defaultBranch: repository.defaultBranch, branch }} />
        {/* Keyed by branch: a change of ?ref= alone keeps client state, and results of one branch must not be shown (and linked) as another's. */}
        <LinkCheck key={branch} repoId={repository.id} refParam={refQuery} />
        <div role="tablist" aria-label="View" className="grid grid-cols-2 rounded-xl border border-slate-200/70 bg-slate-100 p-1">
          {(["docs", "files"] as const).map((t) => (
            <Link key={t} role="tab" aria-selected={tab === t} href={link({ tab: t, dir: nearestVisibleDir(entries, t, dir) })} className={`rounded-lg px-2 py-1.5 text-center text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${tab === t ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"}`}>
              {t === "docs" ? <>Docs <span className="font-mono text-[0.625rem] text-slate-500">.md</span></> : "All files"}
            </Link>
          ))}
        </div>
      </div>
      {tree.truncated && <p role="status" className="mx-3 mt-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-[0.6875rem] leading-snug text-amber-900"><strong>Incomplete tree:</strong> GitHub returned an incomplete file tree for this very large repository. Some files and folders are missing.</p>}
      <FilesPane repoId={repository.id} activePath={activePath}>
        {nodes.length === 0 ? <p className="px-2 py-6 text-center text-xs text-slate-500">{tree.empty ? "This repository is empty." : tab === "docs" ? "No Markdown documents in this repository. Try All files." : "This folder is empty."}</p> : <FileTree nodes={nodes} activePath={activePath} open={openDirs} href={(path) => link({ path })} />}
      </FilesPane>
      <p className="flex items-center justify-between gap-2 border-t border-slate-200 bg-white px-3 py-2 text-[0.6875rem] text-slate-500"><span className="truncate">{tab === "docs" ? "Showing .md files only" : "Markdown, JSON, YAML, CSV, SQL, pictures and PDFs open"}</span></p>
    </>
  );
}
