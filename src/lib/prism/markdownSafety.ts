// Rules for untrusted Markdown (pull request descriptions, comments, review text). Pure, so they are tested directly.
//   * Raw HTML is never interpreted: it is shown as text (comments are left out).
//   * Only absolute http, https and mailto links are ever links. Everything else (javascript:, data:, vbscript:, file:, protocol-relative //host, relative
//     paths, anything with whitespace or control characters inside) is shown as plain text.
//   * Images are never loaded (a remote image reveals the viewer's address to a third party and can track reading): they appear as a labelled link.

const ALLOWED = new Set(["http:", "https:", "mailto:"]);
const BAD_CHARS = /[\u0000-\u0020\u007f-\u009f\u2028\u2029]/;

/** The link, normalised, if it is safe to put in an href; otherwise null. */
export function safeLink(href: string | null | undefined): string | null {
  if (typeof href !== "string") return null;
  const raw = href.trim();
  if (raw === "" || raw.length > 2000 || BAD_CHARS.test(raw)) return null;
  if (raw.startsWith("//")) return null;
  try {
    const url = new URL(raw);
    if (!ALLOWED.has(url.protocol)) return null;
    if ((url.protocol === "http:" || url.protocol === "https:") && !url.hostname) return null;
    if (url.username || url.password) return null; // a link such as trusted.example@evil.example looks like one site and is another
    return url.protocol === "mailto:" ? raw : url.toString();
  } catch {
    return null;
  }
}

/** A short, safe description for an image that is not loaded. */
export function imageNote(alt: string | null | undefined): string {
  const a = typeof alt === "string" ? alt.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120) : "";
  return a ? `Image: ${a}` : "Image";
}
