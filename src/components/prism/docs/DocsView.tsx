import { EmptyState } from "@/components/prism/EmptyState";
import Link from "next/link";
import { notFound } from "next/navigation";
import { prismPageUser } from "@/lib/prism/gate";
import { connectionState } from "@/lib/prism/docs/connection";
import { listUserRepositories } from "@/lib/prism/docs/github";
import { buildTree, isOpenableIn, isTextKind, nearestVisibleDir, safeRepoPath, visibleEntries, type DocsTab, type TreeEntry } from "@/lib/prism/docs/paths";
import { checkDocPath, docsScope, readDocument, readImageSizes, readLastCommit, readTree, withDocs, type DocsFailure } from "@/lib/prism/docs/service";
import { embeddedImagePaths } from "@/lib/prism/docs/references";
import { GITHUB_WEB_URL, isGithubId } from "@/lib/prism/constants";
import DocMarkdown, { docHref } from "./DocMarkdown";
import { docsLinkingEnabled } from "@/lib/prism/flags";
import DocsWorkspace from "./DocsWorkspace";
import DocMeta from "./DocMeta";
import OpenApiView from "./OpenApiView";
import { readOpenApi } from "@/lib/prism/docs/openapi";
import { CsvView, ImageView, JsonView, PdfView } from "./FileViewers";
import FileTree from "./FileTree";
import RepoPicker from "./RepoPicker";
import BranchPicker from "./BranchPicker";
import DocSearch from "./DocSearch";
import LinkCheck from "./LinkCheck";
import { mentionedPullRequests } from "@/lib/prism/docs/markdownPlugins";
import { syncedPullRequests } from "@/lib/prism/docs/prLinks";
import { isSafeRef } from "@/lib/prism/docs/github";

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** A code fence longer than any run of backticks in the text, so the file can never close it early. */
function fenced(lang: string, text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  const f = "`".repeat(longest + 1);
  return `${f}${lang}\n${text.replace(/\n$/, "")}\n${f}\n`;
}
const fileSrc = (repoId: string, path: string, ref: string | null) => `/api/prism/docs/file?${new URLSearchParams({ repositoryId: repoId, path, ...(ref ? { ref } : {}) })}`;
/** The same file on github.com: fixed host, the repository's own full name, branch and path percent-encoded segment by segment. */
const githubUrl = (fullName: string, branch: string, path: string) => `${GITHUB_WEB_URL}/${fullName}/blob/${branch.split("/").map(encodeURIComponent).join("/")}/${path.split("/").map(encodeURIComponent).join("/")}`;

const CONNECT_ERRORS: Record<string, string> = {
  state: "The connection attempt expired or did not match this browser. Try again.",
  denied: "GitHub authorization was cancelled.",
  not_configured: "GitHub Docs is not set up yet. An administrator must configure it.",
  disabled: "Linking GitHub accounts is switched off right now.",
  github_account_in_use: "That GitHub account is already connected to another PRISM user.",
  exchange_failed: "GitHub could not complete the connection. Try again.",
};

// The page for every state without the reading workspace: the same title and subtitle as the pull request pages, then the card.
const Pad = ({ children }: { children: React.ReactNode }) => (
  <div className="space-y-4 p-4 sm:p-6 lg:px-10 lg:py-8">
    <div>
      <h1 className="text-3xl font-bold tracking-tight text-slate-900">GitHub Docs</h1>
      <p className="mt-1.5 text-base text-slate-500">Markdown Documents of your GitHub repositories</p>
    </div>
    {children}
  </div>
);

// The same card as the empty pull request list (artwork, title, text): one look for "nothing to show here yet" across the app.
const Panel = ({ title, children }: { title: string; children?: React.ReactNode }) => <EmptyState title={title}>{children}</EmptyState>;
// A plain anchor on purpose: the connect route answers with a redirect to github.com, which a client-side <Link> must not try to prefetch.
const ConnectLink = ({ label }: { label: string }) => (
  <a href={`/api/prism/docs/connect?next=${encodeURIComponent("/prism/docs")}`} className="inline-block rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
    {label}
  </a>
);

function FailurePanel({ f, contentsHint }: { f: DocsFailure; contentsHint?: boolean }) {
  if (f.code === "reconnect" || f.code === "not_connected") {
    return (
      <Panel title={f.code === "reconnect" ? "Reconnect GitHub" : "Connect GitHub"}>
        <p>{f.message}</p>
        <ConnectLink label={f.code === "reconnect" ? "Reconnect GitHub" : "Link GitHub account"} />
      </Panel>
    );
  }
  if (f.code === "not_found") {
    return (
      <Panel title="Not found">
        <p>This repository or document does not exist, or you no longer have access to it on GitHub.</p>
        {contentsHint && <p className="text-xs text-amber-700">If every document fails like this, the PRISM GitHub App may not have the Contents: read permission yet. An organisation owner has to approve it.</p>}
      </Panel>
    );
  }
  return <Panel title={f.code === "rate_limited" ? "GitHub is busy" : f.code === "no_org_access" ? "No access" : "Unavailable"}><p>{f.message}</p></Panel>;
}

export type DocsViewProps = { repoId?: string; docSegments?: string[]; searchParams: Promise<SP> };

export default async function DocsView({ repoId, docSegments, searchParams }: DocsViewProps) {
  const user = await prismPageUser(); // the layout checks this too, but it does not re-run on a client-side navigation
  if (!user) notFound();
  const sp = await searchParams;

  if (repoId !== undefined && !isGithubId(repoId)) notFound();
  const refRaw = one(sp.ref);
  const ref = refRaw && isSafeRef(refRaw) ? refRaw : null; // a branch other than the default one; GitHub decides whether it exists and may be read
  const doc = docSegments?.length ? checkDocPath(docSegments.join("/")) : null;

  const flash = one(sp.connect_error);
  const notice = flash ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{CONNECT_ERRORS[flash] ?? "Could not connect GitHub."}</p> : one(sp.connected) ? <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">GitHub connected.</p> : null;

  const scope = await docsScope();
  if (!scope) {
    return <Pad>{notice}<Panel title="GitHub Docs isn&apos;t available yet"><p>GitHub Docs only lists pull requests from repositories an administrator has connected. None are connected so far, so there is nothing to display. Ask your PRISM administrator to add the repositories you work in.</p></Panel></Pad>;
  }
  const linking = await docsLinkingEnabled();
  const conn = await connectionState(user.id);
  if (conn.status === "none") return <Pad>{notice}<Panel title="Connect GitHub">{linking ? <><p>Link your GitHub account to read the Markdown documents of the repositories you can access. PRISM only reads: it never changes anything on GitHub.</p><ConnectLink label="Link GitHub account" /></> : <p>GitHub Docs needs each person to link their own GitHub account, and linking is switched off right now. Ask your administrator to switch it on.</p>}</Panel></Pad>;
  if (conn.status === "needs_reconnect") return <Pad>{notice}{linking ? <FailurePanel f={{ status: 401, code: "reconnect", message: "Your GitHub connection has expired or was revoked." }} /> : <Panel title="GitHub link expired"><p>Your GitHub link has expired or was revoked, and linking is switched off right now. Ask your administrator to switch it on.</p></Panel>}</Pad>;

  const repos = await withDocs(user.id, "list", (c) => listUserRepositories(c.token, c.scope.installationId, c.scope.org));
  if (!repos.ok) return <Pad>{notice}<FailurePanel f={repos.failure} /></Pad>;
  const list = repos.value.repositories;

  const accountPill = (
    <span title="Manage your GitHub link from your name at the bottom of the sidebar" className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 shadow-sm">
      <span aria-hidden="true" className="h-2 w-2 rounded-full bg-emerald-500" />
      <span className="hidden sm:inline">Connected as</span> <strong className="font-semibold text-slate-900">@{conn.githubLogin}</strong>
      <span className="hidden text-emerald-700 md:inline">· Read-only</span>
    </span>
  );
  const pickerRepos = list.map((r) => ({ id: r.id, fullName: r.fullName }));
  const header = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="w-72 max-w-full"><RepoPicker repositories={pickerRepos} selected={repoId ?? null} /></div>
      {accountPill}
    </div>
  );
  const incomplete = !repos.value.complete && <p role="status" className="text-xs text-amber-700">The repository list is incomplete (too many repositories). Some may be missing.</p>;

  if (!repoId) {
    return (
      <div>
        <div className="space-y-2 px-4 empty:hidden">{notice}{incomplete}</div>
        <DocsWorkspace
          account={accountPill}
          crumbs={null}
          hasDoc={false}
          files={<div className="space-y-2.5 bg-white p-3"><RepoPicker repositories={pickerRepos} selected={null} /></div>}
        >
          <Panel title="GitHub Docs">{list.length === 0 ? <p>No repository of this organisation is available to your GitHub account through the PRISM GitHub App.</p> : <p>Select a repository to read its Markdown documents.</p>}</Panel>
        </DocsWorkspace>
      </div>
    );
  }
  if (!list.some((r) => r.id === repoId)) notFound(); // not one of THIS person's repositories (the tree read would refuse it as well)
  if (docSegments?.length && !doc?.ok) {
    return <Pad>{header}<Panel title={doc && doc.error === "unsupported" ? "This file type cannot be opened" : "Not found"}><p>{doc && doc.error === "unsupported" ? "GitHub Docs shows Markdown, JSON, YAML, CSV, SQL, pictures and PDFs." : "This document does not exist."}</p></Panel></Pad>;
  }

  const [treeRes, docRes, lastRes] = await Promise.all([
    withDocs(user.id, "read", (c) => readTree(c, repoId, ref)),
    doc?.ok && isTextKind(doc.kind) ? withDocs(user.id, "read", (c) => readDocument(c, repoId, doc.path, ref)) : Promise.resolve(null),
    doc?.ok ? withDocs(user.id, "read", (c) => readLastCommit(c, repoId, doc.path, ref)) : Promise.resolve(null),
  ]);
  const lastCommit = lastRes?.ok ? lastRes.value : null; // a nicety: the page opens without it if GitHub cannot answer
  if (!treeRes.ok) return <Pad>{header}<FailurePanel f={treeRes.failure} contentsHint={!scope.contentsGranted} /></Pad>;
  const { repository, branch, tree } = treeRes.value;
  const refQuery = ref && ref !== repository.defaultBranch ? ref : null;
  const entries: TreeEntry[] = tree.entries;

  const tab: DocsTab = one(sp.tab) === "files" ? "files" : "docs";
  const dirParam = one(sp.dir);
  const wanted = dirParam !== undefined ? (safeRepoPath(dirParam) ?? "") : doc?.ok && doc.path.includes("/") ? doc.path.slice(0, doc.path.lastIndexOf("/")) : "";
  const dir = nearestVisibleDir(entries, tab, wanted);

  const link = (over: { tab?: DocsTab; dir?: string; path?: string | null }) => {
    const t = over.tab ?? tab;
    const d = over.dir ?? dir;
    const path = over.path === undefined ? (doc?.ok ? doc.path : null) : over.path;
    const q = new URLSearchParams();
    if (t === "files") q.set("tab", "files");
    if (d) q.set("dir", d);
    if (refQuery) q.set("ref", refQuery);
    const base = path ? docHref(repository.id, path) : `/prism/docs/${repository.id}`;
    return q.size ? `${base}?${q.toString()}` : base;
  };

  const openApi = docRes?.ok && doc?.ok && (doc.kind === "json" || doc.kind === "yaml") ? readOpenApi(docRes.value.markdown, doc.kind) : null;
  const mdText = docRes?.ok && doc?.ok && (doc.kind === "markdown") ? docRes.value.markdown : "";
  // Pictures the document embeds that exist in this person's tree: their sizes are read (bounded, cached) so the page can reserve their space.
  const blobPaths = new Set(entries.filter((e) => e.type === "blob").map((e) => e.path));
  const imagePaths = mdText && doc?.ok ? [...embeddedImagePaths(mdText, doc.path)].filter((p) => blobPaths.has(p)) : [];
  const [prs, sizesRes] = await Promise.all([
    syncedPullRequests(repository.id, mentionedPullRequests(mdText)),
    imagePaths.length > 0 ? withDocs(user.id, "read", (c) => readImageSizes(c, repository.id, branch, imagePaths)) : Promise.resolve(null),
  ]);
  const imageSizes = sizesRes?.ok ? sizesRes.value : {}; // a failure here only means no reserved space
  const openable = new Set(entries.filter((e) => e.openable).map((e) => e.path));
  const docOk = doc?.ok && isOpenableIn(entries, doc.path);
  const activePath = doc?.ok ? doc.path : null;
  // Folders that start open: the top level, the ancestors of the open document, and the chosen folder with its ancestors.
  const openDirs = new Set<string>();
  for (const base of [activePath ? activePath.slice(0, Math.max(0, activePath.lastIndexOf("/"))) : "", dir]) {
    for (let d = base; d; d = d.includes("/") ? d.slice(0, d.lastIndexOf("/")) : "") openDirs.add(d);
  }
  const nodes = buildTree(visibleEntries(entries, tab));
  for (const n of nodes) if (n.kind === "folder") openDirs.add(n.path); // the top level starts open, so the files are visible at a glance

  const files = (
    <>
      <div className="space-y-2.5 border-b border-slate-200 bg-white p-3">
        <RepoPicker repositories={pickerRepos} selected={repository.id} />
        <BranchPicker repoId={repository.id} current={branch} defaultBranch={repository.defaultBranch} />
        <DocSearch repoId={repository.id} defaultBranch={repository.defaultBranch} branch={branch} />
        <LinkCheck repoId={repository.id} refParam={refQuery} />
        <div role="tablist" aria-label="View" className="grid grid-cols-2 rounded-xl border border-slate-200/70 bg-slate-100 p-1">
          {(["docs", "files"] as const).map((t) => (
            <Link key={t} role="tab" aria-selected={tab === t} href={link({ tab: t, dir: nearestVisibleDir(entries, t, dir) })} className={`rounded-lg px-2 py-1.5 text-center text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${tab === t ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"}`}>
              {t === "docs" ? <>Docs <span className="font-mono text-[0.625rem] text-slate-500">.md</span></> : "All files"}
            </Link>
          ))}
        </div>
      </div>
      {tree.truncated && <p role="status" className="mx-3 mt-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-[0.6875rem] leading-snug text-amber-900"><strong>Incomplete tree:</strong> GitHub returned an incomplete file tree for this very large repository. Some files and folders are missing.</p>}
      <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
        {nodes.length === 0 ? <p className="px-2 py-6 text-center text-xs text-slate-500">{tree.empty ? "This repository is empty." : tab === "docs" ? "No Markdown documents in this repository. Try All files." : "This folder is empty."}</p> : <FileTree nodes={nodes} activePath={activePath} open={openDirs} href={(path) => link({ path })} />}
      </div>
      <p className="flex items-center justify-between gap-2 border-t border-slate-200 bg-white px-3 py-2 text-[0.6875rem] text-slate-500"><span className="truncate">{tab === "docs" ? "Showing .md files only" : "Markdown, JSON, YAML, CSV, SQL, pictures and PDFs open"}</span></p>
    </>
  );

  return (
    <div>
      <div className="space-y-2 px-4 empty:hidden">{notice}{incomplete}</div>
      <DocsWorkspace
        account={accountPill}
        crumbs={{ repo: repository.fullName.split("/")[1], segments: doc?.ok ? doc.path.split("/") : [], branch }}
        hasDoc={Boolean(doc?.ok && docOk && (docRes?.ok || (doc.ok && !isTextKind(doc.kind))))}
        githubUrl={doc?.ok && docOk ? githubUrl(repository.fullName, branch, doc.path) : null}
        files={files}
      >
        {doc?.ok && docOk && lastCommit && <DocMeta commit={lastCommit} repo={repository.fullName} />}
        {!doc ? (
          <Panel title={repository.fullName}><p>{tree.empty ? "This repository has no commits yet." : "Pick a Markdown document from the list to read it."}</p><p className="text-xs text-slate-500">Branch: {branch}</p></Panel>
        ) : !docOk ? (
          <Panel title="Not found"><p>That document is not on the branch {branch}.</p></Panel>
        ) : docRes && !docRes.ok ? (
          <FailurePanel f={docRes.failure} />
        ) : doc.ok && !isTextKind(doc.kind) ? (
          doc.kind === "pdf" ? <PdfView src={fileSrc(repository.id, doc.path, refQuery)} name={doc.path.slice(doc.path.lastIndexOf("/") + 1)} /> : <ImageView src={fileSrc(repository.id, doc.path, refQuery)} name={doc.path.slice(doc.path.lastIndexOf("/") + 1)} />
        ) : docRes?.ok && doc.ok ? (
          (doc.kind === "json" || doc.kind === "yaml") && openApi ? (
            <div className="space-y-4">
              <OpenApiView view={openApi} />
              <details className="text-xs text-slate-500"><summary className="cursor-pointer">Show source</summary><div className="mt-2"><DocMarkdown key={`${repository.id}:${branch}:${doc.path}:src`} markdown={fenced(doc.kind, docRes.value.markdown)} ctx={{ repoId: repository.id, docPath: doc.path, openable, ref: refQuery }} /></div></details>
            </div>
          )
          : doc.kind === "json" ? <JsonView text={docRes.value.markdown} />
          : doc.kind === "csv" ? <CsvView text={docRes.value.markdown} tab={doc.path.toLowerCase().endsWith(".tsv")} />
          : doc.kind === "yaml" || doc.kind === "sql" ? <DocMarkdown key={`${repository.id}:${branch}:${doc.path}`} markdown={fenced(doc.kind, docRes.value.markdown)} ctx={{ repoId: repository.id, docPath: doc.path, openable, ref: refQuery }} />
          : <DocMarkdown key={`${repository.id}:${branch}:${doc.path}`} markdown={docRes.value.markdown} ctx={{ repoId: repository.id, docPath: doc.path, openable, ref: refQuery, repoFullName: repository.fullName, prs, imageSizes }} />
        ) : null}
      </DocsWorkspace>
    </div>
  );
}
