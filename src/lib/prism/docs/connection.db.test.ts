import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Real PostgreSQL, throwaway database only (same refusal as the other database tests). Covers what a mock cannot: tokens encrypted in the real
// column, the two unique keys (one PRISM account <-> one GitHub account), and refresh behaviour under real concurrency.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the GitHub Docs database tests against host '${host}'.`);
process.env.SETTINGS_ENCRYPTION_KEY = "docs-db-test-encryption-key-0123456789";

const { prisma } = await import("@/lib/db");
const { connectionState, deleteConnection, markNeedsReconnect, saveConnection, userToken } = await import("./connection");

const cfg = { clientId: "Iv1.abcdef123456", clientSecret: "secret", callbackUrl: null };
const NOW = Date.parse("2026-11-27T10:00:00Z");
const tokens = (n: string, over: Record<string, unknown> = {}) => ({ accessToken: `ghu_${n}`, refreshToken: `ghr_${n}`, accessExpiresAt: new Date(NOW + 8 * 3600_000), refreshExpiresAt: new Date(NOW + 180 * 86400_000), ...over });
const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

const created: number[] = [];
async function person(tag: string) {
  const u = await prisma.user.create({ data: { name: `docs-${tag}`, email: `docs-${tag}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`, role: "user" } });
  created.push(u.id);
  return u.id;
}
beforeEach(async () => {
  await prisma.prismGithubConnection.deleteMany({ where: { userId: { in: created } } });
});
afterAll(async () => {
  await prisma.prismGithubConnection.deleteMany({ where: { userId: { in: created } } });
  await prisma.user.deleteMany({ where: { id: { in: created } } });
  await prisma.$disconnect();
});

describe("saving a connection", () => {
  it("binds the stable GitHub user id, and stores the tokens encrypted (the column never holds a usable token)", async () => {
    const a = await person("a");
    expect(await saveConnection(a, { id: BigInt(1001), login: "alice" }, tokens("a1"))).toEqual({ ok: true, replacedOther: false });
    const row = await prisma.prismGithubConnection.findUniqueOrThrow({ where: { userId: a } });
    expect(row.githubUserId).toBe(BigInt(1001));
    expect(row.accessTokenEnc).toMatch(/^enc:v1:/);
    expect(row.refreshTokenEnc).toMatch(/^enc:v1:/);
    expect(JSON.stringify(row, (_k, v) => (typeof v === "bigint" ? v.toString() : v))).not.toMatch(/ghu_a1|ghr_a1/);
    expect(await connectionState(a)).toEqual({ status: "active", githubLogin: "alice", githubUserId: "1001" });
  });
  it("one GitHub account can belong to ONE PRISM account: a second person is refused and the first keeps theirs", async () => {
    const a = await person("a");
    const b = await person("b");
    await saveConnection(a, { id: BigInt(1001), login: "alice" }, tokens("a1"));
    expect(await saveConnection(b, { id: BigInt(1001), login: "alice" }, tokens("b1"))).toEqual({ ok: false, reason: "github_account_in_use" });
    expect((await connectionState(b)).status).toBe("none");
    const t = await userToken(a, cfg, { now: () => NOW });
    expect(t).toMatchObject({ ok: true, token: "ghu_a1" });
  });
  it("reconnecting as a different GitHub account replaces the binding (and says so)", async () => {
    const a = await person("a");
    await saveConnection(a, { id: BigInt(1001), login: "alice" }, tokens("a1"));
    expect(await saveConnection(a, { id: BigInt(2002), login: "alice-work" }, tokens("a2"))).toEqual({ ok: true, replacedOther: true });
    expect(await connectionState(a)).toMatchObject({ githubLogin: "alice-work", githubUserId: "2002" });
  });
  it("reconnecting clears needs_reconnect", async () => {
    const a = await person("a");
    await saveConnection(a, { id: BigInt(1001), login: "alice" }, tokens("a1"));
    expect(await markNeedsReconnect(a, "ghu_older")).toBe(false); // a token that has been replaced since: the connection stands
    expect((await connectionState(a)).status).toBe("active");
    expect(await markNeedsReconnect(a, "ghu_a1")).toBe(true);
    expect((await connectionState(a)).status).toBe("needs_reconnect");
    await saveConnection(a, { id: BigInt(1001), login: "alice" }, tokens("a3"));
    expect((await connectionState(a)).status).toBe("active");
  });
});

describe("userToken", () => {
  it("returns only the asking person's own token; nobody else's, and nothing when not connected", async () => {
    const a = await person("a");
    const b = await person("b");
    const c = await person("c");
    await saveConnection(a, { id: BigInt(1), login: "a" }, tokens("a"));
    await saveConnection(b, { id: BigInt(2), login: "b" }, tokens("b"));
    expect(await userToken(a, cfg, { now: () => NOW })).toMatchObject({ token: "ghu_a" });
    expect(await userToken(b, cfg, { now: () => NOW })).toMatchObject({ token: "ghu_b" });
    expect(await userToken(c, cfg, { now: () => NOW })).toEqual({ ok: false, reason: "not_connected" });
  });
  it("refreshes an expiring token once even under concurrent requests (a refresh token is single use), and stores the rotated pair", async () => {
    const a = await person("a");
    await saveConnection(a, { id: BigInt(1), login: "a" }, tokens("old", { accessExpiresAt: new Date(NOW + 30_000) })); // inside the safety margin
    const f = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 25));
      return ok({ access_token: "ghu_new", expires_in: 28800, refresh_token: "ghr_new", refresh_token_expires_in: 15811200 });
    });
    const results = await Promise.all(Array.from({ length: 6 }, () => userToken(a, cfg, { now: () => NOW, fetch: f as never })));
    expect(f).toHaveBeenCalledTimes(1);
    expect(results.every((r) => r.ok && r.token === "ghu_new")).toBe(true);
    const row = await prisma.prismGithubConnection.findUniqueOrThrow({ where: { userId: a } });
    expect(row.accessTokenEnc).not.toContain("ghu_new");
    expect(await userToken(a, cfg, { now: () => NOW })).toMatchObject({ token: "ghu_new" }); // no further refresh needed
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("a refresh token GitHub refuses (revoked, reused or expired) marks needs_reconnect for good, and the next call does not even ask GitHub", async () => {
    const a = await person("a");
    await saveConnection(a, { id: BigInt(1), login: "a" }, tokens("old", { accessExpiresAt: new Date(NOW - 1000) }));
    const f = vi.fn(async () => ok({ error: "bad_refresh_token" }));
    expect(await userToken(a, cfg, { now: () => NOW, fetch: f as never })).toEqual({ ok: false, reason: "needs_reconnect" });
    expect((await connectionState(a)).status).toBe("needs_reconnect");
    expect(await userToken(a, cfg, { now: () => NOW, fetch: f as never })).toEqual({ ok: false, reason: "needs_reconnect" });
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("a refresh that cannot reach GitHub is 'unavailable', and does NOT disconnect anyone", async () => {
    const a = await person("a");
    await saveConnection(a, { id: BigInt(1), login: "a" }, tokens("old", { accessExpiresAt: new Date(NOW - 1000) }));
    expect(await userToken(a, cfg, { now: () => NOW, fetch: (async () => { throw new TypeError("fetch failed"); }) as never })).toEqual({ ok: false, reason: "unavailable" });
    expect((await connectionState(a)).status).toBe("active");
  });
  it("an expired refresh token needs a reconnect without calling GitHub", async () => {
    const a = await person("a");
    await saveConnection(a, { id: BigInt(1), login: "a" }, tokens("old", { accessExpiresAt: new Date(NOW - 1000), refreshExpiresAt: new Date(NOW - 1) }));
    const f = vi.fn();
    expect(await userToken(a, cfg, { now: () => NOW, fetch: f as never })).toEqual({ ok: false, reason: "needs_reconnect" });
    expect(f).not.toHaveBeenCalled();
  });
  it("a token that never expires needs no refresh; a forced refresh without a refresh token needs a reconnect", async () => {
    const a = await person("a");
    await saveConnection(a, { id: BigInt(1), login: "a" }, { accessToken: "ghu_forever", refreshToken: null, accessExpiresAt: null, refreshExpiresAt: null });
    expect(await userToken(a, cfg, { now: () => NOW + 400 * 86400_000 })).toMatchObject({ token: "ghu_forever" });
    expect(await userToken(a, cfg, { refused: "ghu_forever", now: () => NOW })).toEqual({ ok: false, reason: "needs_reconnect" });
  });
});

describe("two writers", () => {
  it("a refresh that lost to another process's refresh uses the newer token and does not disconnect the person", async () => {
    const a = await person("a");
    await saveConnection(a, { id: BigInt(1), login: "a" }, tokens("old", { accessExpiresAt: new Date(NOW - 1000) }));
    const f = vi.fn(async () => {
      await saveConnection(a, { id: BigInt(1), login: "a" }, tokens("other")); // the other process stores its pair while GitHub refuses our used refresh token
      return ok({ error: "bad_refresh_token" });
    });
    expect(await userToken(a, cfg, { now: () => NOW, fetch: f as never })).toMatchObject({ ok: true, token: "ghu_other" });
    expect((await connectionState(a)).status).toBe("active");
  });
  it("a refresh that finishes after the person disconnected does not bring the connection back", async () => {
    const a = await person("a");
    await saveConnection(a, { id: BigInt(1), login: "a" }, tokens("old", { accessExpiresAt: new Date(NOW - 1000) }));
    const f = vi.fn(async () => {
      await prisma.prismGithubConnection.deleteMany({ where: { userId: a } });
      return ok({ access_token: "ghu_new", expires_in: 28800, refresh_token: "ghr_new", refresh_token_expires_in: 15811200 });
    });
    expect(await userToken(a, cfg, { now: () => NOW, fetch: f as never })).toEqual({ ok: false, reason: "not_connected" });
    expect((await connectionState(a)).status).toBe("none");
  });
});

describe("disconnecting", () => {
  it("deletes the row, asks GitHub to revoke the token, and the person can connect again", async () => {
    const a = await person("a");
    await saveConnection(a, { id: BigInt(1), login: "a" }, tokens("a"));
    const f = vi.fn(async () => new Response(null, { status: 204 }));
    expect(await deleteConnection(a, cfg, f as never)).toEqual({ removed: true, revoked: true });
    expect((f.mock.calls[0] as unknown as [string, RequestInit])[1].method).toBe("DELETE");
    expect(JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ access_token: "ghu_a" });
    expect((await connectionState(a)).status).toBe("none");
    expect(await deleteConnection(a, cfg, f as never)).toEqual({ removed: false, revoked: false });
    expect(await saveConnection(a, { id: BigInt(1), login: "a" }, tokens("again"))).toMatchObject({ ok: true });
  });
  it("says so when GitHub did not confirm the revocation; the connection is gone here all the same", async () => {
    const a = await person("a");
    await saveConnection(a, { id: BigInt(1), login: "a" }, tokens("a"));
    expect(await deleteConnection(a, cfg, (async () => new Response("{}", { status: 500 })) as never)).toEqual({ removed: true, revoked: false });
    expect((await connectionState(a)).status).toBe("none");
  });
  it("deleting the PRISM account removes the connection with it", async () => {
    const a = await person("a");
    await saveConnection(a, { id: BigInt(1), login: "a" }, tokens("a"));
    await prisma.user.delete({ where: { id: a } });
    created.splice(created.indexOf(a), 1);
    expect(await prisma.prismGithubConnection.count({ where: { userId: a } })).toBe(0);
  });
});
