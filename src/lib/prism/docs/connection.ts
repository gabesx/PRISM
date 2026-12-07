import { prisma } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/secretBox";
import { PrismGithubError } from "../github/errors";
import type { UserAuthConfig } from "./credentials";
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
  return { ok: true, replacedOther: !!before && before.githubUserId !== gh.id };
}

export async function markNeedsReconnect(userId: number): Promise<void> {
  await prisma.prismGithubConnection.updateMany({ where: { userId }, data: { status: "needs_reconnect" } });
}
export async function markOk(userId: number): Promise<void> {
  await prisma.prismGithubConnection.updateMany({ where: { userId, status: "active" }, data: { lastOkAt: new Date() } });
}

export async function deleteConnection(userId: number, cfg: UserAuthConfig | null, f?: FetchLike): Promise<boolean> {
  const c = await prisma.prismGithubConnection.findUnique({ where: { userId } });
  if (!c) return false;
  await prisma.prismGithubConnection.delete({ where: { userId } });
  if (cfg) {
    try {
      await revokeToken(cfg, decryptSecret(c.accessTokenEnc), f);
    } catch {
      /* the key was rotated or the token is unreadable: nothing to revoke from here */
    }
  }
  return true;
}

export type TokenResult = { ok: true; token: string; githubUserId: bigint } | { ok: false; reason: "not_connected" | "needs_reconnect" | "unavailable" };

// A refresh token is single-use: two refreshes at once would burn it. One in-flight refresh per person, in this process.
const refreshing = new Map<number, Promise<TokenResult>>();

export async function userToken(userId: number, cfg: UserAuthConfig, opts: { forceRefresh?: boolean; fetch?: FetchLike; now?: () => number } = {}): Promise<TokenResult> {
  const c = await prisma.prismGithubConnection.findUnique({ where: { userId } });
  if (!c) return { ok: false, reason: "not_connected" };
  if (c.status !== "active") return { ok: false, reason: "needs_reconnect" };
  const now = (opts.now ?? Date.now)();
  const expiring = c.accessExpiresAt !== null && c.accessExpiresAt.getTime() - REFRESH_MARGIN_MS <= now;
  if (!expiring && !opts.forceRefresh) {
    try {
      return { ok: true, token: decryptSecret(c.accessTokenEnc), githubUserId: c.githubUserId };
    } catch {
      return { ok: false, reason: "unavailable" }; // unreadable (key rotated): a person cannot fix this by reconnecting, an administrator can
    }
  }
  const inflight = refreshing.get(userId);
  if (inflight) return inflight;
  const run = (async (): Promise<TokenResult> => {
    if (!c.refreshTokenEnc || (c.refreshExpiresAt && c.refreshExpiresAt.getTime() <= now)) {
      await markNeedsReconnect(userId);
      return { ok: false, reason: "needs_reconnect" };
    }
    try {
      const t = await refreshTokens(cfg, decryptSecret(c.refreshTokenEnc), opts.fetch, now);
      await prisma.prismGithubConnection.update({
        where: { userId },
        data: { accessTokenEnc: encryptSecret(t.accessToken), refreshTokenEnc: t.refreshToken ? encryptSecret(t.refreshToken) : null, accessExpiresAt: t.accessExpiresAt, refreshExpiresAt: t.refreshExpiresAt, lastOkAt: new Date() },
      });
      return { ok: true, token: t.accessToken, githubUserId: c.githubUserId };
    } catch (e) {
      if (e instanceof PrismGithubError && (e.kind === "unauthorized" || e.kind === "rejected" || e.kind === "forbidden")) {
        await markNeedsReconnect(userId); // a refused refresh token is a definitive answer: the person must reconnect
        return { ok: false, reason: "needs_reconnect" };
      }
      return { ok: false, reason: "unavailable" }; // network / rate limit / 5xx: try again later, do not disconnect anyone
    }
  })().finally(() => refreshing.delete(userId));
  refreshing.set(userId, run);
  return run;
}
