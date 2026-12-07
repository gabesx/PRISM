// Browser-safe sort helpers for the team table and the squad/tribe rollup table.
//
// RollupTable (a client component) needs sortRollupRows, but team.ts also imports the issue loaders, the leave
// store and the cache, which would drag Prisma into the browser bundle. Keep this file free of database, Redis and
// Node-only imports (src/lib/clientBoundary.test.ts enforces it). team.ts re-exports sortRollupRows.
import type { RollupRow } from "./team";

export function signedCmp(cmp: number, dir: "asc" | "desc"): number {
  return dir === "desc" ? -cmp : cmp;
}

export function finiteNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function sortRollupRows(rows: RollupRow[], sort: string, dir: "asc" | "desc"): RollupRow[] {
  return [...rows].sort((a, b) => {
    let cmp: number;
    if (sort === "key") cmp = a.key.toLowerCase().localeCompare(b.key.toLowerCase());
    else if (sort === "health") {
      const ha = a.health_counts ?? { red: 0, yellow: 0, green: 0 };
      const hb = b.health_counts ?? { red: 0, yellow: 0, green: 0 };
      cmp = ha.red - hb.red || ha.yellow - hb.yellow || ha.green - hb.green;
    } else if (sort in a) {
      cmp = finiteNumber(a[sort as keyof RollupRow]) - finiteNumber(b[sort as keyof RollupRow]);
    } else {
      cmp = a.completed_point - b.completed_point;
    }
    return signedCmp(cmp, dir);
  });
}
