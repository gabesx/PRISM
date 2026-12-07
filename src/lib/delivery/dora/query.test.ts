import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseDoraQuery, parsePage } from "./query";
import { UNMAPPED } from "./load";

const sp = (s: string) => new URLSearchParams(s);
const status = (x: unknown) => (x && typeof x === "object" && "status" in x ? (x as { status: number }).status : 0);

describe("DORA query parsing", () => {
  it("parses a valid period as half-open UTC instants and defaults the bucket", () => {
    const q = parseDoraQuery(sp("from=2026-03-01&to=2026-03-31"));
    expect(q).toMatchObject({ bucket: "week", repositoryId: null, squad: null, service: null });
    if (!("period" in q)) throw new Error("expected a query");
    expect(q.period.from.toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(q.period.to.toISOString()).toBe("2026-04-01T00:00:00.000Z");
  });
  it("rejects periods over 366 days, a reversed period, bad buckets and bad ids with 422", () => {
    expect(status(parseDoraQuery(sp("from=2025-01-01&to=2026-03-01")))).toBe(422);
    expect(status(parseDoraQuery(sp("from=2026-03-02&to=2026-03-01")))).toBe(422);
    expect(status(parseDoraQuery(sp("from=2026-03-01&to=2026-03-02&bucket=year")))).toBe(422);
    expect(status(parseDoraQuery(sp("from=2026-03-01&to=2026-03-02&repository=abc")))).toBe(422);
    expect(status(parseDoraQuery(sp("from=2026-03-01&to=2026-03-02&service=%3Cscript%3E")))).toBe(422);
  });
  it("maps the unmapped squad token", () => {
    expect(parseDoraQuery(sp("from=2026-03-01&to=2026-03-02&squad=unmapped"))).toMatchObject({ squad: UNMAPPED });
  });
  it("paginates with a default of 50 and a maximum of 100", () => {
    expect(parsePage(sp(""))).toEqual({ page: 1, pageSize: 50 });
    expect(status(parsePage(sp("pageSize=101")))).toBe(422);
    expect(status(parsePage(sp("page=0")))).toBe(422);
    expect(status(parsePage(sp("page=-1")))).toBe(422);
  });
});

describe("DORA routes", () => {
  const routes = ["src/app/api/performance/delivery/dora/route.ts", "src/app/api/performance/delivery/dora/drilldown/route.ts"];
  it("are dynamic, gated by deliveryGate with the right capability and never use the shared cache", () => {
    const [summary, drill] = routes.map((r) => readFileSync(r, "utf8"));
    for (const src of [summary, drill]) { expect(src).toContain('export const dynamic = "force-dynamic"'); expect(src).not.toMatch(/performance\/cache["']|\bcached\(|unstable_cache/); }
    expect(summary).toContain('deliveryGate("metrics", "delivery.view")');
    expect(drill).toContain('deliveryGate("metrics", "delivery.view_evidence")');
  });
});
