import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn<() => Promise<unknown>>();
vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: query } }));

const ask = async () => {
  const { GET } = await import("./route");
  const r = await GET();
  return { status: r.status, body: await r.text(), headers: r.headers };
};

beforeEach(() => {
  vi.resetModules(); // the last answer is kept in the module
  query.mockReset();
  return () => void vi.useRealTimers();
});

describe("GET /api/healthz", () => {
  it("answers ok without an identity when the database answers", async () => {
    query.mockResolvedValue([{ "?column?": 1 }]);
    const r = await ask();
    expect(r).toMatchObject({ status: 200, body: "ok" });
    expect(r.headers.get("cache-control")).toBe("no-store");
  });
  it("answers not ok, and not why, when the database does not", async () => {
    query.mockRejectedValue(new Error("Can't reach database server at db.internal:5432"));
    expect(await ask()).toMatchObject({ status: 503, body: "not ok" });
  });
  it("does not wait for a database that hangs", async () => {
    vi.useFakeTimers();
    query.mockReturnValue(new Promise(() => undefined));
    const { isAlive } = await import("@/lib/liveness");
    const alive = isAlive();
    await vi.advanceTimersByTimeAsync(2_100);
    expect(await alive).toBe(false);
  });
  it("asks the database once for many callers, and again after a few seconds", async () => {
    query.mockResolvedValue([]);
    const { isAlive } = await import("@/lib/liveness");
    expect(await Promise.all([isAlive(1_000), isAlive(1_000), isAlive(5_000)])).toEqual([true, true, true]);
    expect(query).toHaveBeenCalledTimes(1);
    query.mockRejectedValue(new Error("down"));
    expect(await isAlive(7_000)).toBe(false);
  });
  it("is what the container's health check asks", () => {
    expect(readFileSync("docker/Dockerfile.web", "utf8")).toMatch(/HEALTHCHECK [^\n]*\/api\/healthz/);
  });
});
