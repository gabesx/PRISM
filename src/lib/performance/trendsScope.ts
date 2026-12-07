/** Parse a `divisions` query param (comma-separated) into a lowercased set; null = no filter. */
export function parseDivisions(raw: string | null): Set<string> | null {
  if (!raw) return null;
  const list = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return list.length ? new Set(list) : null;
}
