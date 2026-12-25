// The address of a document in the GitHub Docs reader. Pure and free of imports, so a client component may use it.

/** `repoId` is GitHub's numeric repository id (not PRISM's own); `ref` is a branch or commit SHA, null for the default branch. */
export function docHref(repoId: string, path: string, fragment = "", ref: string | null = null): string {
  const query = ref ? `?ref=${encodeURIComponent(ref)}` : "";
  return `/prism/docs/${encodeURIComponent(repoId)}/${path.split("/").map(encodeURIComponent).join("/")}${query}${fragment ? `#${encodeURIComponent(fragment)}` : ""}`;
}
