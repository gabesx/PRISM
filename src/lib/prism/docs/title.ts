/** The browser-tab title for a GitHub Docs address: the open document's file name, or "GitHub Docs" when no document is open. Pure, so it needs no GitHub call. */
export function docTitle(path: string[] | undefined): string {
  const last = path?.length ? path[path.length - 1] : "";
  let name = last;
  try {
    name = decodeURIComponent(last);
  } catch {
    /* keep the raw segment */
  }
  name = name.trim().slice(0, 120);
  return name ? `${name} · GitHub Docs` : "GitHub Docs";
}
