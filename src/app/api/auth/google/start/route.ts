import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import * as client from "openid-client";
import { getCurrentUser, getSessionId, hasPermission } from "@/lib/auth";
import { hitThrottle } from "@/lib/authThrottle";
import { clientIp } from "@/lib/clientIp";
import { logAuthInfra } from "@/lib/authLog";
import { findIdentityForUser } from "@/lib/identities";
import { hasRecentReauth } from "@/lib/reauth";
import { getGoogleProviderState, isGoogleOperational, providerFingerprint, readGoogleProviderConfig, ssoKilled } from "@/lib/oidc/googleConfig";
import { getProviderConfiguration } from "@/lib/oidc/discovery";
import { buildAuthorizationRequest } from "@/lib/oidc/protocol";
import { createFlow, OidcUnavailableError, type FlowIntent } from "@/lib/oidc/flows";
import { resolveDestination } from "@/lib/oidc/destination";
import { setBinderCookie } from "@/lib/oidc/cookies";

/**
 * Start a Google authorization round trip. POST (never a plain link), so another site cannot start a flow in someone's browser.
 *
 *  - login  : public. Only while Google is operational (enabled, verified, not switched off by the server's environment).
 *  - link   : a signed-in user connecting their own Google account. Needs a recent reauthentication, server-side.
 *  - reauth : a signed-in user with a linked Google account proving it again (fresh Google login, same account).
 *  - test   : an administrator verifying the provider configuration; creates no session, no user and no link.
 *
 * The flow is bound to this browser (binder cookie) and, for the signed-in intents, to this user and this session.
 */
const noStore = { "Cache-Control": "no-store" };
const json = (body: unknown, status: number, headers: Record<string, string> = {}) => NextResponse.json(body, { status, headers: { ...noStore, ...headers } });
const UNAVAILABLE = { success: false, message: "Google sign-in is not available." };

const INTENTS: readonly FlowIntent[] = ["login", "link", "reauth", "test"];

export async function POST(req: NextRequest) {
  if (ssoKilled()) return json(UNAVAILABLE, 404);

  let body: { intent?: unknown; next?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ success: false, message: "Invalid request." }, 400);
  }
  const intent = INTENTS.find((i) => i === body.intent);
  if (!intent) return json({ success: false, message: "Invalid request." }, 400);

  const windowSeconds = 10 * 60;
  let userId: number | null = null;
  let sessionId: string | null = null;

  try {
    if (intent !== "login") {
      const user = await getCurrentUser();
      sessionId = await getSessionId();
      if (!user) return json({ success: false, message: "Please sign in again." }, 401);
      if (!sessionId) return json({ success: false, message: "Please sign in again before continuing." }, 409);
      userId = user.id;

      if (intent === "test" && !hasPermission(user, "manage_settings")) return json({ success: false, message: "Forbidden." }, 403);
      if (intent === "link" || intent === "reauth") {
        const linked = (await findIdentityForUser(user.id, "google")) !== null;
        if (intent === "link" && linked) return json({ success: false, message: "A Google account is already connected." }, 409);
        if (intent === "reauth" && !linked) return json({ success: false, message: "No Google account is connected." }, 409);
        // Connecting needs a recent proof of who is at the keyboard (their password, or Google again), checked here on the server.
        if (intent === "link" && !(await hasRecentReauth(sessionId))) return json({ success: false, message: "Confirm your password first.", reauth_required: true }, 403);
        // Until Google is switched on for everyone, an administrator may connect their account, so the provider can be verified
        // end to end by someone who will really be able to use it.
        if (!(await isGoogleOperational())) {
          const verified = (await getGoogleProviderState()).state === "verified";
          if (!(verified && hasPermission(user, "manage_settings") && intent === "link")) return json(UNAVAILABLE, 409);
        }
      }
    } else if (!(await isGoogleOperational())) {
      return json(UNAVAILABLE, 409);
    }

    const ipKey = intent === "login" ? "oidc:start:login:ip" : "oidc:start:ip";
    const checks = [hitThrottle(ipKey, clientIp(req), 20, windowSeconds)];
    if (userId !== null) checks.push(hitThrottle("oidc:start:user", String(userId), 20, windowSeconds));
    const results = await Promise.all(checks);
    const blocked = results.filter((r) => !r.allowed);
    if (blocked.length > 0) {
      return json({ success: false, message: "Too many attempts. Please try again later." }, 429, { "Retry-After": String(Math.max(...blocked.map((r) => r.retryAfterSeconds))) });
    }

    const cfg = await readGoogleProviderConfig();
    if (!cfg) {
      const state = await getGoogleProviderState();
      return json(intent === "test" ? { success: false, message: "Google sign-in is not fully configured.", missing: state.missing } : UNAVAILABLE, 409);
    }

    let configuration;
    try {
      configuration = await getProviderConfiguration(cfg);
    } catch (error) {
      logAuthInfra("oidc_discovery", error);
      return json({ success: false, message: "Could not reach Google. Please try again." }, 502);
    }

    const state = client.randomState();
    const nonce = client.randomNonce();
    const codeVerifier = client.randomPKCECodeVerifier();
    const binder = randomBytes(32).toString("base64url");
    try {
      await createFlow({
        intent,
        state,
        nonce,
        codeVerifier,
        binder,
        configFingerprint: providerFingerprint(cfg),
        userId,
        sessionId,
        nextPath: resolveDestination(intent, typeof body.next === "string" ? body.next : null),
      });
    } catch (error) {
      if (!(error instanceof OidcUnavailableError)) logAuthInfra("oidc_flow", error);
      return json({ success: false, message: "Google sign-in is temporarily unavailable." }, 503);
    }

    const reauth = intent === "reauth";
    const url = await buildAuthorizationRequest(configuration, {
      redirectUri: cfg.redirectUri,
      state,
      nonce,
      codeVerifier,
      prompt: reauth ? "login" : "select_account",
      ...(reauth ? { maxAge: 0 } : {}),
    });
    const res = json({ success: true, url: url.href }, 200);
    setBinderCookie(res, binder);
    return res;
  } catch (error) {
    logAuthInfra("oidc_start", error);
    return json({ success: false, message: "Google sign-in is temporarily unavailable." }, 503);
  }
}
