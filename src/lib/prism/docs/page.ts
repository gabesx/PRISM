import type { LastCommit } from "./github";
import type { ImageSize } from "./imageSize";
import { mentionedPullRequests } from "./markdownPlugins";
import { isTextKind, readmePath, type FileKind } from "./paths";
import { syncedPullRequests } from "./prLinks";
import { embeddedImagePaths } from "./references";
import { readDocument, readImageSizes, readLastCommit, readRepositories, readTree, settle, withDocs, type Read } from "./service";

// Everything one GitHub Docs page reads, in one `withDocs`: one token, one check of the repository, and the parts side by side. The repository list, the
// tree and the document each keep their own failure, because the page shows them differently.

export type OpenRepository = {
  /** The document read: the one asked for, or the repository's README when none was. */
  doc: { path: string; kind: FileKind } | null;
  tree: Read<Awaited<ReturnType<typeof readTree>>>;
  /** Null when no document is open, or it is a picture or PDF (the browser loads those itself). */
  document: Read<Awaited<ReturnType<typeof readDocument>>> | null;
  /** A nicety: null when there is none or GitHub could not say. */
  lastCommit: LastCommit | null;
  imageSizes: Record<string, ImageSize>;
  /** Pull request number -> PRISM id, for the ones the document mentions. */
  pullRequests: Record<number, number>;
};
export type DocsPage = { list: Read<Awaited<ReturnType<typeof readRepositories>>>; open: OpenRepository | null };

export async function loadDocsPage(userId: number, open: { repoId: string; doc: { path: string; kind: FileKind } | null; ref: string | null } | null): Promise<Read<DocsPage>> {
  return withDocs(userId, "list", async (c): Promise<DocsPage> => {
    const listing = settle(readRepositories(c), "list");
    if (!open) return { list: await listing, open: null };
    const { repoId, ref } = open;
    const treeRead = settle(readTree(c, repoId, ref));
    const chosen = open.doc
      ? Promise.resolve(open.doc)
      : treeRead.then((t) => {
          const readme = t.ok ? readmePath(t.value.tree.entries) : null;
          return readme ? { path: readme, kind: "markdown" as const } : null;
        });
    const [list, tree, doc, document, commit] = await Promise.all([
      listing,
      treeRead,
      chosen,
      chosen.then((d) => (d && isTextKind(d.kind) ? settle(readDocument(c, repoId, d.path, ref)) : null)),
      chosen.then((d) => (d ? settle(readLastCommit(c, repoId, d.path, ref)) : null)),
    ]);
    const read: OpenRepository = { doc, tree, document, lastCommit: commit?.ok ? commit.value : null, imageSizes: {}, pullRequests: {} };
    // Only one of THIS person's repositories goes any further; the page answers 404 for any other.
    const mine = list.ok && list.value.repositories.some((r) => r.id === repoId);
    if (!mine || !tree.ok || doc?.kind !== "markdown" || !document?.ok) return { list, open: read };
    const { repository, branch, tree: files } = tree.value;
    const { markdown } = document.value;
    const blobs = new Set(files.entries.filter((e) => e.type === "blob").map((e) => e.path));
    const [imageSizes, pullRequests] = await Promise.all([
      readImageSizes(c, repository.id, branch, [...embeddedImagePaths(markdown, doc.path)].filter((p) => blobs.has(p))),
      syncedPullRequests(repository.id, mentionedPullRequests(markdown)),
    ]);
    return { list, open: { ...read, imageSizes, pullRequests } };
  });
}
