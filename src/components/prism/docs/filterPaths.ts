/** The paths that contain every word typed, those with a match in the file name first; the shorter path wins among equals. */
export function filterPaths(paths: readonly string[], query: string): string[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const score = (p: string) => (words.every((w) => p.slice(p.lastIndexOf("/") + 1).toLowerCase().includes(w)) ? 0 : 1);
  return paths.filter((p) => words.every((w) => p.toLowerCase().includes(w))).sort((a, b) => score(a) - score(b) || a.length - b.length || a.localeCompare(b));
}
