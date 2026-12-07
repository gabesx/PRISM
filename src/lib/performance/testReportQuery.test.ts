import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { NONE, parseListParams } from "./testReportListParams";

const queryRaw = vi.fn();
vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: (...args: unknown[]) => queryRaw(...args) } }));

const { buildOrder, buildWhere, queryReports, queryReportsForExport, EXPORT_CAP } = await import("./testReportQuery");

const sqlOf = (fragment: Prisma.Sql) => fragment.sql.replace(/\s+/g, " ").trim();
const raw = (id: number, over: Record<string, unknown> = {}) => ({ id, projectKey: "CSE", release: `R${id}`, year: 2026, squad: "CSE", updatedAt: new Date("2026-02-01T00:00:00Z"), status: "Approved", releasedOn: "2026-01-20", releaseState: "released", checklistDone: 2, checklistTotal: 4, ...over });

beforeEach(() => queryRaw.mockReset());

describe("buildWhere", () => {
  it("is TRUE with no filters", () => {
    expect(sqlOf(buildWhere(parseListParams({})))).toBe("TRUE");
  });

  it("binds every user value as a parameter and never puts it in the SQL text", () => {
    const where = buildWhere(parseListParams({ q: "check'out; drop", project: "CSE", squad: "Up'stream", year: "2026", status: "Rejected" }));
    expect(where.sql).not.toMatch(/drop|Up'stream|check'out/i);
    expect(where.values).toEqual(expect.arrayContaining(["%check'out;%", "%drop%", ["CSE"], "Up'stream", 2026, ["Rejected"]]));
  });

  it("matches every search word against project, release, squad and year", () => {
    const where = buildWhere(parseListParams({ q: "2025 cse" }));
    expect((where.sql.match(/ILIKE/g) ?? []).length).toBe(8);
    expect(where.sql.match(/\) AND \(/g)).toHaveLength(1);
  });

  it("escapes LIKE wildcards in the search", () => {
    expect(buildWhere(parseListParams({ q: "50%_off" })).values).toContain("%50\\%\\_off%");
  });

  it("maps the none value to documents without a squad, year or project", () => {
    const where = buildWhere(parseListParams({ squad: NONE, year: NONE, project: NONE }));
    expect(sqlOf(where)).toContain("squad = ''");
    expect(sqlOf(where)).toContain("year IS NULL");
    expect(where.values).toEqual(expect.arrayContaining([[""]]));
  });

  it("filters by release state with today bound as a parameter, so the day boundary is decided in one place", () => {
    const where = buildWhere(parseListParams({ released: ["released", "scheduled"] }), undefined, "2026-11-01");
    expect(sqlOf(where)).toContain("released_on <= ?::date");
    expect(where.values).toEqual(expect.arrayContaining(["2026-11-01", ["released", "scheduled"]]));
    expect(sqlOf(buildWhere(parseListParams({ released: ["not_released"] })))).toContain("released_on IS NULL");
  });

  it("limits to chosen ids for the export of selected rows", () => {
    expect(buildWhere(parseListParams({}), [3, 5]).values).toEqual([[3, 5]]);
  });
});

describe("buildOrder", () => {
  it("orders by the chosen column with a stable tie-break", () => {
    expect(sqlOf(buildOrder(parseListParams({ sort: "year", dir: "asc" })))).toBe("year ASC NULLS LAST, updated_at DESC, id DESC");
    expect(sqlOf(buildOrder(parseListParams({ sort: "release", dir: "desc" })))).toContain("substring(release from ?::text)");
    expect(sqlOf(buildOrder(parseListParams({ sort: "status", dir: "asc" })))).toContain("WHEN 'Draft' THEN 1 WHEN 'In Review' THEN 2");
    expect(sqlOf(buildOrder(parseListParams({ sort: "released", dir: "desc" })))).toBe("released_on DESC NULLS LAST, updated_at DESC, id DESC");
    expect(sqlOf(buildOrder(parseListParams({ sort: "title", dir: "desc" })))).toContain("LOWER(release) DESC");
  });

  it("can only produce SQL from the fixed column table, whatever the URL says", () => {
    const sql = sqlOf(buildOrder(parseListParams({ sort: "id; drop table users", dir: "asc; drop" })));
    expect(sql).toBe("updated_at DESC NULLS LAST, updated_at DESC, id DESC");
  });
});

describe("queryReports", () => {
  const facetRows = [
    { kind: "project", value: "CSE", count: 2 },
    { kind: "project", value: "ABC", count: 5 },
    { kind: "squad", value: "Upstream", count: 1 },
    { kind: "squad", value: "CSE", count: 6 },
    { kind: "year", value: "2025", count: 1 },
    { kind: "year", value: "2026", count: 6 },
    { kind: "status", value: "Approved", count: 3 },
    { kind: "release", value: "released", count: 4 },
    { kind: "release", value: "not_released", count: 2 },
  ];
  const answer = (count: number, rows: unknown[]) =>
    queryRaw.mockImplementation((strings: TemplateStringsArray | Prisma.Sql) => {
      const text = Array.isArray(strings) ? (strings as unknown as string[]).join("?") : "";
      if (text.includes("COUNT(*)::int AS count FROM test_reports WHERE")) return Promise.resolve([{ count }]);
      if (text.includes("UNION ALL")) return Promise.resolve(facetRows);
      return Promise.resolve(rows);
    });

  it("returns one page with the total, the page count and facets sorted for display", async () => {
    answer(120, [raw(1), raw(2)]);
    const out = await queryReports(parseListParams({ size: "25", page: "2" }));
    expect(out).toMatchObject({ total: 120, pages: 5, page: 2, size: 25 });
    expect(out.rows.map((r) => r.id)).toEqual([1, 2]);
    expect(out.rows[0].updatedAt).toBe("2026-02-01T00:00:00.000Z");
    expect(out.rows[0]).toMatchObject({ releasedOn: "2026-01-20", releaseState: "released", checklistDone: 2, checklistTotal: 4 });
    expect(out.facets.projects.map((f) => f.value)).toEqual(["ABC", "CSE"]);
    expect(out.facets.squads.map((f) => f.value)).toEqual(["CSE", "Upstream"]);
    expect(out.facets.years.map((f) => f.value)).toEqual(["2026", "2025"]);
    expect(out.facets.releases).toEqual([{ value: "released", count: 4 }, { value: "not_released", count: 2 }]);
  });

  it("asks the database for only one page: the limit is the page size and the offset skips earlier pages", async () => {
    answer(120, []);
    await queryReports(parseListParams({ size: "25", page: "3" }));
    const pageQuery = queryRaw.mock.calls.find((c) => (c[0] as string[]).join("?").includes("OFFSET"))!;
    expect(pageQuery.slice(1)).toEqual(expect.arrayContaining([25, 50]));
  });

  it("clamps a page past the end to the last page", async () => {
    answer(30, [raw(1)]);
    const out = await queryReports(parseListParams({ size: "25", page: "99" }));
    expect(out).toMatchObject({ page: 2, pages: 2 });
  });

  it("shows page 1 of 1 for no results", async () => {
    answer(0, []);
    expect(await queryReports(parseListParams({ q: "nothing" }))).toMatchObject({ total: 0, pages: 1, page: 1, rows: [] });
  });
});

describe("queryReportsForExport", () => {
  it("caps the export and says so", async () => {
    queryRaw.mockResolvedValue(Array.from({ length: EXPORT_CAP + 1 }, (_, i) => raw(i + 1)));
    const out = await queryReportsForExport(parseListParams({}));
    expect(out.rows).toHaveLength(EXPORT_CAP);
    expect(out.capped).toBe(true);
    queryRaw.mockResolvedValue([raw(1)]);
    expect(await queryReportsForExport(parseListParams({}), [1])).toMatchObject({ capped: false });
  });
});
