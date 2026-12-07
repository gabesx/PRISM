import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { prismGate } from "@/lib/prism/gate";
import { errorCode } from "@/lib/prism/github/errors";
import { buildCallbackUrl, requestOriginOf } from "@/lib/prism/docs/credentials";
import { saveConnection } from "@/lib/prism/docs/connection";
import { INTEGRATIONS_PATH, OAUTH_COOKIE, readOauthCookie } from "@/lib/prism/docs/oauthCookie";
import { docsLinkingEnabled } from "@/lib/prism/flags";
import { docsScope } from "@/lib/prism/docs/service";
import { exchangeCode, fetchGithubUser, revokeToken } from "@/lib/prism/docs/userAuth";

// The return from github.com. Order: PRISM session and capability, the state cookie (bound to THIS user and compared in constant time), then the
// code exchange, then the stable numeric GitHub user id. Nothing GitHub sends back is echoed into the redirect: only a fixed error code.

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function GET(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const done = (path: string, code?: string) => {
    const url = new URL(path, req.url);
    if (code) url.searchParams.set("connect_error", code);
    else url.searchParams.set("connected", "1");
    const res = NextResponse.redirect(url);
    res.cookies.set(OAUTH_COOKIE, "", { maxAge: 0, path: "/api/prism/docs/connect" });
    res.headers.set("Cache-Control", "private, no-store");
    return res;
  };
  if (!(await docsLinkingEnabled())) return done("/settings/account", "disabled");
  const cookie = readOauthCookie(req.cookies.get(OAUTH_COOKIE)?.value);
  const q = req.nextUrl.searchParams;
  const state = q.get("state") ?? "";
  const code = q.get("code") ?? "";
  if (!cookie || cookie.u !== gate.user.id || !state || !same(state, cookie.s)) return done(INTEGRATIONS_PATH, "state");
  if (q.get("error") || !code || code.length > 200) return done(cookie.n, "denied"); // the person cancelled, or GitHub refused
  const scope = await docsScope();
  const callback = buildCallbackUrl(requestOriginOf(req.headers)); // identical to the URL the authorization request used
  if (!scope || !callback.ok) return done(INTEGRATIONS_PATH, "not_configured");
  try {
    const tokens = await exchangeCode(scope.cfg, code, callback.url, cookie.v);
    const gh = await fetchGithubUser(tokens.accessToken);
    const saved = await saveConnection(gate.user.id, gh, tokens);
    if (!saved.ok) {
      await revokeToken(scope.cfg, tokens.accessToken);
      return done(cookie.n, "github_account_in_use");
    }
    await prisma.auditLog.create({ data: { userId: gate.user.id, action: "prism.github_docs_connected", details: JSON.stringify({ githubUserId: gh.id.toString(), githubLogin: gh.login, replacedOther: saved.replacedOther }) } });
    return done(cookie.n);
  } catch (e) {
    // Only the failure KIND is kept (never the response: it can carry codes or tokens), so an administrator can tell a bad secret from an outage.
    await prisma.auditLog.create({ data: { userId: gate.user.id, action: "prism.github_docs_connect_failed", details: JSON.stringify({ kind: errorCode(e) }) } }).catch(() => undefined);
    return done(cookie.n, "exchange_failed");
  }
}
