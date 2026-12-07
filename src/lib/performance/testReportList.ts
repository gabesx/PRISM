// The Test Report Completion documents list: search, filters and folders. Pure, so the rules are tested without a browser.

export type ListDoc = { id: number; projectKey: string; release: string; squad: string; year: number | null; updatedAt: string };

/** A filter value meaning "all", and one meaning "documents that have none". */
export const ALL = "";
export const NONE = "__none__";

export type ListFilters = { q: string; year: string; squad: string; project: string };
export const NO_FILTERS: ListFilters = { q: "", year: ALL, squad: ALL, project: ALL };

export type GroupBy = "project" | "squad" | "year";
export const GROUP_LABELS: Record<GroupBy, string> = { project: "Project", squad: "Squad", year: "Year" };

export type Folder<T extends ListDoc = ListDoc> = { key: string; label: string; docs: T[] };

export const YEAR_MIN = 2000;
export const YEAR_MAX = 2100;

export function filtersActive(f: ListFilters): boolean {
  return f.q.trim() !== "" || f.year !== ALL || f.squad !== ALL || f.project !== ALL;
}

/** Every word typed must appear in the project key, release, squad or year (any order, any case). */
export function filterDocs<T extends ListDoc>(docs: T[], f: ListFilters): T[] {
  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean);
  return docs.filter((d) => {
    if (f.year !== ALL && (f.year === NONE ? d.year !== null : String(d.year) !== f.year)) return false;
    if (f.squad !== ALL && (f.squad === NONE ? d.squad !== "" : d.squad !== f.squad)) return false;
    if (f.project !== ALL && (f.project === NONE ? d.projectKey !== "" : d.projectKey !== f.project)) return false;
    if (words.length === 0) return true;
    const haystack = `${d.projectKey} ${d.release} ${d.squad} ${d.year ?? ""}`.toLowerCase();
    return words.every((w) => haystack.includes(w));
  });
}

const keyOf = (d: ListDoc, by: GroupBy): string => (by === "project" ? d.projectKey : by === "squad" ? d.squad : d.year === null ? "" : String(d.year));

const labelOf = (key: string, by: GroupBy): string =>
  key !== "" ? key : by === "project" ? "No project" : by === "squad" ? "No squad" : "No year";

/** Documents in folders by project, squad or year. Years run newest first, the rest A to Z, and the "none" folder is last. */
export function groupDocs<T extends ListDoc>(docs: T[], by: GroupBy): Folder<T>[] {
  const folders = new Map<string, Folder<T>>();
  for (const d of docs) {
    const key = keyOf(d, by);
    let folder = folders.get(key);
    if (!folder) {
      folder = { key, label: labelOf(key, by), docs: [] };
      folders.set(key, folder);
    }
    folder.docs.push(d);
  }
  return [...folders.values()].sort((a, b) => {
    if (a.key === "" || b.key === "") return a.key === "" ? 1 : -1;
    return by === "year" ? Number(b.key) - Number(a.key) : a.key.localeCompare(b.key);
  });
}

export type Facets = {
  years: number[];
  squads: string[];
  projects: string[];
  hasNoYear: boolean;
  hasNoSquad: boolean;
  hasNoProject: boolean;
};

/** What the filter dropdowns offer: only values some document has, so no filter can come back empty by itself. */
export function facetsOf(docs: ListDoc[]): Facets {
  const years = new Set<number>();
  const squads = new Set<string>();
  const projects = new Set<string>();
  for (const d of docs) {
    if (d.year !== null) years.add(d.year);
    if (d.squad) squads.add(d.squad);
    if (d.projectKey) projects.add(d.projectKey);
  }
  return {
    years: [...years].sort((a, b) => b - a),
    squads: [...squads].sort((a, b) => a.localeCompare(b)),
    projects: [...projects].sort((a, b) => a.localeCompare(b)),
    hasNoYear: docs.some((d) => d.year === null),
    hasNoSquad: docs.some((d) => d.squad === ""),
    hasNoProject: docs.some((d) => d.projectKey === ""),
  };
}

/** A year typed in a form: whole number in range, or null when blank. `undefined` means invalid. */
export function parseYear(value: unknown): number | null | undefined {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "string" && /^\d{4}$/.test(value.trim()) ? Number(value.trim()) : value;
  return typeof n === "number" && Number.isInteger(n) && n >= YEAR_MIN && n <= YEAR_MAX ? n : undefined;
}
