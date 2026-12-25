import { docHref } from "@/lib/prism/docs/href";

const SHA = /^[0-9a-f]{40}$/;
/** Is the document being read as it was at one commit, rather than on a branch? */
export const isCommit = (ref: string | null): ref is string => ref !== null && SHA.test(ref);
/** A branch by its name; a full commit SHA (a link from a pull request or the history) short, as GitHub shows it. */
export const refLabel = (ref: string): string => (isCommit(ref) ? `commit ${ref.slice(0, 7)}` : ref);
/** The same place on another branch (null: the default one): the open document, or the repository's page. */
export const branchHref = (repoId: string, path: string | null, ref: string | null): string => (path ? docHref(repoId, path, "", ref) : `/prism/docs/${encodeURIComponent(repoId)}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`);
