// GitHub-style heading anchors: lower-case, punctuation removed, spaces to hyphens, repeats numbered (-1, -2). One slugger per document.
export function createSlugger() {
  const seen = new Map<string, number>();
  return (text: string): string => {
    const base =
      text
        .toLowerCase()
        .trim()
        .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "")
        .replace(/ /g, "-") || "section";
    const n = seen.get(base);
    seen.set(base, (n ?? 0) + 1);
    return n === undefined ? base : `${base}-${n}`;
  };
}
