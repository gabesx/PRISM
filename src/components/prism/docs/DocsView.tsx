import Link from "next/link";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { GITHUB_WEB_URL, isGithubId } from "@/lib/prism/constants";
import { connectionState } from "@/lib/prism/docs/connection";
import { isPinned, listEntries, recordOpened } from "@/lib/prism/docs/entries";
import { isSafeRef } from "@/lib/prism/docs/github";
import { loadDocsPage } from "@/lib/prism/docs/page";
import { isOpenableIn, isTextKind, nearestVisibleDir, safeRepoPath, type DocsTab } from "@/lib/prism/docs/paths";
import { checkDocPath, docsScope } from "@/lib/prism/docs/service";
import { docsLinkingEnabled } from "@/lib/prism/flags";
import { prismPageUser } from "@/lib/prism/gate";
import DocBody from "./DocBody";
import DocHistory from "./DocHistory";
import DocMeta from "./DocMeta";
import DocSearch from "./DocSearch";
import DocsFiles from "./DocsFiles";
import { ConnectLink, ConnectNotice, FailurePanel, Pad, Panel } from "./DocsStates";
import DocsWorkspace from "./DocsWorkspace";
import PinButton from "./PinButton";
import RecentDocs from "./RecentDocs";
import { branchHref, isCommit, refLabel } from "./refLabel";
import RepoPicker from "./RepoPicker";

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const fileSrc = (repoId: string, path: string, ref: string | null) => `/api/prism/docs/file?${new URLSearchParams({ repositoryId: repoId, path, ...(ref ? { ref } : {}) })}`;
/** The same file on github.com: fixed host, the repository's own full name, branch and path percent-encoded segment by segment. */
const githubUrl = (fullName: string, branch: string, path: string) => `${GITHUB_WEB_URL}/${fullName}/blob/${branch.split("/").map(encodeURIComponent).join("/")}/${path.split("/").map(encodeURIComponent).join("/")}`;

export type DocsViewProps = { repoId?: string; docSegments?: string[]; searchParams: Promise<SP> };

/** Decides which state the page is in. The reads are in lib/prism/docs/page.ts, the states without a document in DocsStates, the file pane in DocsFiles. */
export default async function DocsView({ repoId, docSegments, searchParams }: DocsViewProps) {
  const user = await prismPageUser(); // the layout checks this too, but it does not re-run on a client-side navigation
  if (!user) notFound();
  const sp = await searchParams;

  if (repoId !== undefined && !isGithubId(repoId)) notFound();
  const refRaw = one(sp.ref);
  const ref = refRaw && isSafeRef(refRaw) ? refRaw : null; // a branch other than the default one; GitHub decides whether it exists and may be read
  const checked = docSegments?.length ? checkDocPath(docSegments.join("/")) : null;
  const asked = checked?.ok ? checked : null;
  const here = repoId ? branchHref(repoId, asked?.path ?? null, ref) : "/prism/docs";

  const notice = <ConnectNotice error={one(sp.connect_error)} connected={Boolean(one(sp.connected))} />;

  const scope = await docsScope();
  if (!scope) {
    return <Pad>{notice}<Panel title="GitHub Docs isn&apos;t available yet"><p>GitHub Docs shows the documents of your GitHub repositories, but it has not been set up yet. Ask your PRISM administrator to finish the GitHub App setup in Settings.</p></Panel></Pad>;
  }
  const [linking, conn] = await Promise.all([docsLinkingEnabled(), connectionState(user.id)]);
  if (conn.status === "none") return <Pad>{notice}<Panel title="Connect GitHub">{linking ? <><p>Link your GitHub account to read the Markdown documents of the repositories you can access. PRISM only reads: it never changes anything on GitHub.</p><ConnectLink label="Link GitHub account" next={here} /></> : <p>GitHub Docs needs each person to link their own GitHub account, and linking is switched off right now. Ask your administrator to switch it on.</p>}</Panel></Pad>;
  if (conn.status === "needs_reconnect") return <Pad>{notice}{linking ? <FailurePanel next={here} f={{ status: 401, code: "reconnect", message: "Your GitHub connection has expired or was revoked." }} /> : <Panel title="GitHub link expired"><p>Your GitHub link has expired or was revoked, and linking is switched off right now. Ask your administrator to switch it on.</p></Panel>}</Pad>;

  const badPath = checked && !checked.ok ? checked.error : null;
  const page = await loadDocsPage(user.id, repoId && !badPath ? { repoId, doc: asked, ref } : null);
  if (!page.ok) return <Pad>{notice}<FailurePanel f={page.failure} next={here} /></Pad>;
  const repos = page.value.list;
  if (!repos.ok) return <Pad>{notice}<FailurePanel f={repos.failure} next={here} /></Pad>;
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
  const top = <div className="space-y-2 px-4 empty:hidden">{notice}{!repos.value.complete && <p role="status" className="text-xs text-amber-700">The repository list is incomplete (too many repositories). Some may be missing.</p>}</div>;

  if (!repoId) {
    const entries = await listEntries(user.id);
    return (
      <div>
        {top}
        <DocsWorkspace account={accountPill} crumbs={null} hasDoc={false} files={<div className="space-y-2.5 bg-white p-3"><RepoPicker repositories={pickerRepos} selected={null} /><DocSearch repository={null} /></div>}>
          <Panel title="GitHub Docs">{list.length === 0 ? <p>No repository of this organisation is available to your GitHub account through the PRISM GitHub App.</p> : <p>Select a repository to read its Markdown documents.</p>}</Panel>
          <RecentDocs items={entries} />
        </DocsWorkspace>
      </div>
    );
  }
  if (!list.some((r) => r.id === repoId)) notFound(); // not one of THIS person's repositories (the tree read would refuse it as well)
  const open = page.value.open;
  if (!open) return <Pad>{header}<Panel title={badPath === "unsupported" ? "This file type cannot be opened" : "Not found"}><p>{badPath === "unsupported" ? "GitHub Docs shows Markdown, JSON, YAML, CSV, SQL, pictures and PDFs." : "This document does not exist."}</p></Panel></Pad>;
  if (!open.tree.ok) return <Pad>{header}<FailurePanel f={open.tree.failure} next={here} contentsHint={!scope.contentsGranted} /></Pad>;

  const doc = open.doc;
  const { repository, branch, tree } = open.tree.value;
  const refQuery = ref && ref !== repository.defaultBranch ? ref : null;
  const tab: DocsTab = one(sp.tab) === "files" ? "files" : "docs";
  const dirParam = one(sp.dir);
  const wanted = dirParam !== undefined ? (safeRepoPath(dirParam) ?? "") : doc?.path.includes("/") ? doc.path.slice(0, doc.path.lastIndexOf("/")) : "";
  const inTree = doc !== null && isOpenableIn(tree.entries, doc.path);
  const onGithub = inTree ? githubUrl(repository.fullName, branch, doc.path) : null;
  const text = open.document;
  const shown = inTree && (!isTextKind(doc.kind) || Boolean(text?.ok));
  const commit = isCommit(refQuery);
  // Only a document that was asked for and shown goes on the person's own list; one version of it, or a README shown by default, does not.
  if (shown && asked && !commit) after(() => recordOpened(user.id, conn.githubUserId, { repoId: repository.id, repoFullName: repository.fullName, path: doc.path, ref: refQuery }).catch(() => undefined));
  const pinned = shown && asked && !commit ? await isPinned(user.id, repository.id, doc.path, refQuery) : null;

  return (
    <div>
      {top}
      <DocsWorkspace
        account={accountPill}
        crumbs={{ repo: repository.fullName.split("/")[1], segments: doc ? doc.path.split("/") : [], branch: refLabel(branch) }}
        hasDoc={shown}
        docKey={doc && `${repository.id}:${branch}:${doc.path}`}
        actions={doc && pinned !== null && <PinButton key={`${branch}:${doc.path}`} repositoryId={repository.id} path={doc.path} docRef={refQuery} pinned={pinned} />}
        githubUrl={onGithub}
        files={<DocsFiles repositories={pickerRepos} repository={repository} branch={branch} refQuery={refQuery} tree={tree} tab={tab} dir={nearestVisibleDir(tree.entries, tab, wanted)} activePath={doc?.path ?? null} askedPath={asked?.path ?? null} />}
      >
        {!doc ? (
          <Panel title={repository.fullName}><p>{tree.empty ? "This repository has no commits yet." : "Pick a Markdown document from the list to read it."}</p><p className="text-xs text-slate-500">Branch: {refLabel(branch)}</p></Panel>
        ) : !inTree ? (
          <Panel title="Not found"><p>{tree.truncated ? "That document is not in the part of the file list GitHub returned for this very large repository." : `That document is not ${commit ? "in" : "on the branch"} ${refLabel(branch)}.`}</p><Link href={branchHref(repository.id, null, refQuery)} className="text-indigo-700 underline">Open the repository instead</Link></Panel>
        ) : text && !text.ok ? (
          <FailurePanel f={text.failure} next={here} githubUrl={onGithub} />
        ) : (
          <>
            {commit && <p role="status" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">You are reading this document as it was at {refLabel(branch)}. <Link href={branchHref(repository.id, doc.path, null)} className="font-medium underline">Open the latest version</Link></p>}
            {open.lastCommit && <DocMeta commit={open.lastCommit} repo={repository.fullName} />}
            <DocHistory key={`history:${branch}:${doc.path}`} repoId={repository.id} path={doc.path} docRef={refQuery} />
            <DocBody
              key={`${repository.id}:${branch}:${doc.path}`}
              kind={doc.kind}
              text={text?.value.markdown ?? ""}
              src={fileSrc(repository.id, doc.path, refQuery)}
              ctx={{ repoId: repository.id, docPath: doc.path, openable: new Set(tree.entries.filter((e) => e.openable).map((e) => e.path)), ref: refQuery, repoFullName: repository.fullName, prs: open.pullRequests, imageSizes: open.imageSizes }}
            />
          </>
        )}
      </DocsWorkspace>
    </div>
  );
}
