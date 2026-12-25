import { prisma } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/secretBox";
import { PrismGithubError } from "../github/errors";
import type { UserAuthConfig } from "./credentials";
import { forgetEntries } from "./entries";
import { forgetPerson } from "./etagCache";
import { refreshTokens, revokeToken, type FetchLike, type UserTokens } from "./userAuth";

// The stored per-person GitHub authorization. Tokens are encrypted at rest; this is the only module that reads them back. A person's token is
// only ever returned for THAT person's PRISM account (the lookup is by the signed-in user's id, never by anything the client sends).

const REFRESH_MARGIN_MS = 60_000;

export type ConnectionState =
  | { status: "none" }
  | { status: "active" | "needs_reconnect"; githubLogin: string; githubUserId: string };

export async function connectionState(userId: number): Promise<ConnectionState> {
  const c = await prisma.prismGithubConnection.findUnique({ where: { userId }, select: { status: true, githubLogin: true, githubUserId: true } });
  if (!c) return { status: "none" };
  return { status: c.status === "active" ? "active" : "needs_reconnect", githubLogin: c.githubLogin, githubUserId: c.githubUserId.toString() };
}

/** Bind (or re-bind) a person's GitHub account. One GitHub account can belong to one PRISM account only. */
export async function saveConnection(userId: number, gh: { id: bigint; login: string }, t: UserTokens): Promise<{ ok: true; replacedOther: boolean } | { ok: false; reason: "github_account_in_use" }> {
  const owner = await prisma.prismGithubConnection.findUnique({ where: { githubUserId: gh.id }, select: { userId: true } });
  if (owner && owner.userId !== userId) return { ok: false, reason: "github_account_in_use" };
  const before = await prisma.prismGithubConnection.findUnique({ where: { userId }, select: { githubUserId: true } });
  const data = {
    githubUserId: gh.id,
    githubLogin: gh.login,
    accessTokenEnc: encryptSecret(t.accessToken),
    refreshTokenEnc: t.refreshToken ? encryptSecret(t.refreshToken) : null,
    accessExpiresAt: t.accessExpiresAt,
    refreshExpiresAt: t.refreshExpiresAt,
    status: "active",
    lastOkAt: new Date(),
  };
  await prisma.prismGithubConnection.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  if (before?.githubUserId !== gh.id) {
    // What was opened or kept as another GitHub account does not carry over.
    if (before) forgetPerson(before.githubUserId);
    await forgetEntries(userId);
  }
  return { ok: true, replacedOther: !!before && before.githubUserId !== gh.id };
}

// Every write below that ends or replaces a connection names the stored token it was decided on (the ciphertext, which is new on every save). A refresh or a
// reconnect that got there first, in this process or another, therefore changes no row, and its newer token stands.
const endStored = async (userId: number, accessTokenEnc: string): Promise<boolean> =>
  (await prisma.prismGithubConnection.updateMany({ where: { userId, accessTokenEnc }, data: { status: "needs_reconnect" } })).count > 0;

/** GitHub refused `token`: the person must reconnect, unless a newer token has been stored since. Returns whether the connection was marked. */
export async function markNeedsReconnect(userId: number, token: string): Promise<boolean> {
  const c = await prisma.prismGithubConnection.findUnique({ where: { userId }, select: { accessTokenEnc: true, githubUserId: true } });
  try {
    if (!c || decryptSecret(c.accessTokenEnc) !== token) return false;
  } catch {
    return false; // unreadable: an administrator's problem, not this person's
  }
  const ended = await endStored(userId, c.accessTokenEnc);
  if (ended) forgetPerson(c.githubUserId);
  return ended;
}

const OK_EVERY_MS = 5 * 60_000; // "last used" is only shown to people, so it need not be written on every read
export async function markOk(userId: number): Promise<void> {
  const now = Date.now();
  await prisma.prismGithubConnection.updateMany({ where: { userId, status: "active", OR: [{ lastOkAt: null }, { lastOkAt: { lt: new Date(now - OK_EVERY_MS) } }] }, data: { lastOkAt: new Date(now) } });
}

/** `revoked` is false when GitHub did not confirm that the token is gone; the stored connection is deleted either way. */
export async function deleteConnection(userId: number, cfg: UserAuthConfig | null, f?: FetchLike): Promise<{ removed: boolean; revoked: boolean }> {
  const c = await prisma.prismGithubConnection.findUnique({ where: { userId } });
  if (!c) return { removed: false, revoked: false };
  await prisma.prismGithubConnection.delete({ where: { userId } });
  forgetPerson(c.githubUserId);
  await forgetEntries(userId); // after the connection: see recordOpened
  let revoked = false;
  if (cfg) {
    try {
      revoked = await revokeToken(cfg, decryptSecret(c.accessTokenEnc), f);
    } catch {
      /* the key was rotated or the token is unreadable: nothing to revoke from here */
    }
  }
  return { removed: true, revoked };
}

export type TokenResult = { ok: true; token: string; githubUserId: bigint } | { ok: false; reason: "not_connected" | "needs_reconnect" | "unavailable" };

// A refresh token is single-use: two refreshes at once would burn it. One in-flight refresh per person, in this process.
const refreshing = new Map<number, Promise<TokenResult>>();

type Row = { status: string; accessTokenEnc: string; githubUserId: bigint };
/** The stored token as it is, without refreshing. */
function storedToken(c: Row | null): TokenResult {
  if (!c) return { ok: false, reason: "not_connected" };
  if (c.status !== "active") return { ok: false, reason: "needs_reconnect" };
  try {
    return { ok: true, token: decryptSecret(c.accessTokenEnc), githubUserId: c.githubUserId };
  } catch {
    return { ok: false, reason: "unavailable" }; // unreadable (key rotated): a person cannot fix this by reconnecting, an administrator can
  }
}
const reread = async (userId: number) => storedToken(await prisma.prismGithubConnection.findUnique({ where: { userId } }));

/**
 * This person's token, refreshed when it is about to expire. `refused` is the token GitHub just answered 401 to: it is refreshed only if it is still the
 * stored one, because another request may have replaced it already and a second refresh would invalidate the token that request is using.
 */
export async function userToken(userId: number, cfg: UserAuthConfig, opts: { refused?: string; fetch?: FetchLike; now?: () => number } = {}): Promise<TokenResult> {
  const c = await prisma.prismGithubConnection.findUnique({ where: { userId } });
  if (!c || c.status !== "active") return storedToken(c);
  const now = (opts.now ?? Date.now)();
  const expiring = c.accessExpiresAt !== null && c.accessExpiresAt.getTime() - REFRESH_MARGIN_MS <= now;
  if (!expiring) {
    const stored = storedToken(c);
    if (!stored.ok || stored.token !== opts.refused) return stored;
  }
  const inflight = refreshing.get(userId);
  if (inflight) return inflight;
  const run = (async (): Promise<TokenResult> => {
    if (!c.refreshTokenEnc || (c.refreshExpiresAt && c.refreshExpiresAt.getTime() <= now)) {
      return (await endStored(userId, c.accessTokenEnc)) ? { ok: false, reason: "needs_reconnect" } : reread(userId);
    }
    try {
      const t = await refreshTokens(cfg, decryptSecret(c.refreshTokenEnc), opts.fetch, now);
      const saved = await prisma.prismGithubConnection.updateMany({
        where: { userId, accessTokenEnc: c.accessTokenEnc },
        data: { accessTokenEnc: encryptSecret(t.accessToken), refreshTokenEnc: t.refreshToken ? encryptSecret(t.refreshToken) : null, accessExpiresAt: t.accessExpiresAt, refreshExpiresAt: t.refreshExpiresAt, lastOkAt: new Date() },
      });
      return saved.count > 0 ? { ok: true, token: t.accessToken, githubUserId: c.githubUserId } : reread(userId); // disconnected or reconnected meanwhile
    } catch (e) {
      if (e instanceof PrismGithubError && (e.kind === "unauthorized" || e.kind === "rejected" || e.kind === "forbidden")) {
        // A refused refresh token is a definitive answer (the person must reconnect), unless someone else has used it and stored the new pair.
        return (await endStored(userId, c.accessTokenEnc)) ? { ok: false, reason: "needs_reconnect" } : reread(userId);
      }
      return { ok: false, reason: "unavailable" }; // network / rate limit / 5xx: try again later, do not disconnect anyone
    }
  })().finally(() => refreshing.delete(userId));
  refreshing.set(userId, run);
  return run;
}
