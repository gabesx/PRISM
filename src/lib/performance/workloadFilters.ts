// The Projects tab's filter state as a URL (client-safe, pure). One source of truth for the address: the page reads it once for the initial
// state, the view writes it back on every change. Existing parameters (`tab`, `year`, `tribe`, `squad`, anything else) are never dropped.
//
//   tribe, squad   as before
//   year           as before (always written)
//   engineer       engineer ids, comma-separated        ?engineer=12,40  (not `person`: the Person form tab owns that one, a single id)
//   project        epic names, one parameter each        ?project=Checkout&project=Search

export type ProjectsFilters = { tribe: string; squad: string; year: number; people: number[]; projects: string[] };

const MAX_PEOPLE = 200;
const MAX_PROJECTS = 50;

type Raw = string | string[] | undefined | null;
const list = (v: Raw): string[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

/** Engineer ids from `?engineer=`: positive integers only, no duplicates, in the order given. */
export function parsePeople(v: Raw): number[] {
  const out: number[] = [];
  for (const part of list(v).flatMap((x) => x.split(","))) {
    const n = Number(part.trim());
    if (part.trim() !== "" && Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n);
  }
  return out.slice(0, MAX_PEOPLE);
}

/** Project (epic) names from `?project=`: non-empty, trimmed, no duplicates. */
export function parseProjects(v: Raw): string[] {
  const out: string[] = [];
  for (const p of list(v)) {
    const name = p.trim().slice(0, 200);
    if (name && !out.includes(name)) out.push(name);
  }
  return out.slice(0, MAX_PROJECTS);
}

/** Write the filters into `url` (a copy is returned), leaving every other parameter as it was. A cleared filter is removed, `year` is always set. */
export function withFilterParams(url: URL, f: ProjectsFilters): URL {
  const next = new URL(url.href);
  const set = (k: string, v: string) => (v ? next.searchParams.set(k, v) : next.searchParams.delete(k));
  set("tribe", f.tribe);
  set("squad", f.squad);
  next.searchParams.set("year", String(f.year));
  set("engineer", f.people.join(","));
  next.searchParams.delete("project");
  for (const p of f.projects) next.searchParams.append("project", p);
  return next;
}

/** The query the projects API takes for these filters: the engineer filter goes to the server (it changes the whole form); the project filter does not. */
export function apiParams(f: Pick<ProjectsFilters, "tribe" | "squad" | "year" | "people">): URLSearchParams {
  const p = new URLSearchParams({ year: String(f.year) });
  if (f.tribe) p.set("tribe", f.tribe);
  if (f.squad) p.set("squad", f.squad);
  if (f.people.length) p.set("engineer", f.people.join(","));
  return p;
}
