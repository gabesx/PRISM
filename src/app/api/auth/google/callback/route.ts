import { NextRequest, NextResponse } from "next/server";
import type { User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { createSession, getCurrentUser, getSessionId, hasPermission } from "@/lib/auth";
import { hitThrottle } from "@/lib/authThrottle";
import { clientIp } from "@/lib/clientIp";
import { logAuthInfra } from "@/lib/authLog";
import { recordSecurityEvent } from "@/lib/audit/security";
import { findIdentityForUser, IdentityConflictError, linkIdentity, touchIdentityLogin } from "@/lib/identities";
import { createLinkChallenge, setLinkChallengeCookie } from "@/lib/linkChallenges";
import { markReauthenticated } from "@/lib/reauth";
import { appPublicUrl, getGoogleProviderState, isGoogleOperational, providerFingerprint, readGoogleProviderConfig, recordVerificationFailure, recordVerificationSuccess, ssoKilled } from "@/lib/oidc/googleConfig";
import { getProviderConfiguration } from "@/lib/oidc/discovery";
import { completeAuthorization, OidcFailure, type VerifiedGoogleIdentity } from "@/lib/oidc/protocol";
import { BINDER_PATTERN, STATE_PATTERN, consumeFlow, type ConsumedFlow } from "@/lib/oidc/flows";
import { resolveDestination, withOutcome } from "@/lib/oidc/destination";
import { REGISTRATION_IP_LIMIT, requestRegistration } from "@/lib/registration";
import { hasInvitedAccount, resolveGoogleSignIn, type DenyReason } from "@/lib/oidc/signIn";
import { BINDER_COOKIE, clearBinderCookie } from "@/lib/oidc/cookies";

/**
 * Where Google sends the browser back. Whatever the outcome, the browser is redirected to a clean URL (the code and state it
 * arrived with are never repeated), and the binder cookie is cleared.
 *
 * Order matters: cheap checks first, then the ATOMIC single-use consumption of the flow, and only then anything that talks to
 * the provider. A browser that did not start the flow, a replay, an expired flow and a made-up state are indistinguishable from
 * the outside and all stop at the consumption step.
 *
 * What each intent does with the verified identity:
 *   login  - a linked account gets a session; an unlinked account whose address matches must also prove its password (link
 *            challenge); everything else is refused. Never creates a user, never links on the email alone.
 *   link   - the signed-in user attaches this Google account to themselves.
 *   reauth - the signed-in user proved, with a fresh Google login, that they still control their linked account.
 *   test   - an administrator verified the provider configuration; nothing else changes.
 *
 * Failures redirect with a short reason from a closed list; for a sign-in the visitor only ever sees "could not sign in". Nothing
 * the provider said, no token, no code and no state is ever put in a URL, a log line or an audit row.
 */
type Reason = "flow_invalid" | "session_mismatch" | "config_changed" | "provider_error" | "unavailable" | "rate_limited" | "identity_conflict" | "not_allowed" | "different_account" | OidcFailure["code"];

const OUTCOME_KEY = { test: "google_test", link: "google_link", reauth: "google_reauth", login: "google_login" } as const;

function redirect(req: NextRequest, path: string): NextResponse {
  const base = appPublicUrl() ?? req.nextUrl.origin; // the configured origin, never the Host the request claimed
  const res = NextResponse.redirect(new URL(path, base), 303);
  res.headers.set("Cache-Control", "no-store");
  clearBinderCookie(res);
  return res;
}

const SIGN_IN_FAILED = "/login?error=sso";

async function audit(event: Parameters<typeof recordSecurityEvent>[0]): Promise<void> {
  await recordSecurityEvent(event).catch((error) => logAuthInfra("audit", error)); // a failed audit write must not change the outcome
}

export async function GET(req: NextRequest) {
  if (ssoKilled()) return NextResponse.json({ success: false, message: "Not found." }, { status: 404, headers: { "Cache-Control": "no-store" } });

  let intent: ConsumedFlow["intent"] | null = null;
  const fail = async (reason: Reason, destination = "/settings") => {
    // Before the flow is known (a made-up or replayed state), a visitor who is not signed in belongs on the sign-in page.
    const anonymous = intent === null && (await getCurrentUser().catch(() => null)) === null;
    if (intent === "login" || anonymous) return redirect(req, SIGN_IN_FAILED);
    return redirect(req, withOutcome(destination, "failed", reason, OUTCOME_KEY[intent ?? "test"]));
  };

  try {
    const ip = await hitThrottle("oidc:callback:ip", clientIp(req), 30, 10 * 60);
    if (!ip.allowed) return await fail("rate_limited");

    const params = req.nextUrl.searchParams;
    const state = params.get("state") ?? "";
    const binder = req.cookies.get(BINDER_COOKIE)?.value ?? "";
    if (!STATE_PATTERN.test(state) || !BINDER_PATTERN.test(binder)) return await fail("flow_invalid");

    // The single-use barrier. After this line the flow is spent, whatever happens next.
    const flow = await consumeFlow({ state, binder });
    if (!flow) return await fail("flow_invalid");
    intent = flow.intent;
    const destination = resolveDestination(flow.intent, flow.nextPath);

    // The signed-in intents belong to one user's one session: the same person, in the same session, must bring them back.
    let user: User | null = null;
    if (flow.intent !== "login") {
      user = await getCurrentUser();
      const needsAdmin = flow.intent === "test";
      if (!user || user.id !== flow.userId || (await getSessionId()) !== flow.sessionId || (needsAdmin && !hasPermission(user, "manage_settings"))) {
        return await fail("session_mismatch", destination);
      }
    } else if (!(await isGoogleOperational())) {
      return await fail("not_allowed", destination); // switched off between starting and finishing
    }

    if (params.get("error")) {
      if (flow.intent === "test" && user) await recordVerificationFailure(user.id, "provider_error");
      else await audit({ actorId: user?.id ?? null, action: "auth.sso_failed", resourceType: "account", resourceId: user?.id ?? null, details: { intent: flow.intent, reason: "provider_error" } });
      return await fail("provider_error", destination);
    }
    const code = params.get("code") ?? "";
    if (code === "" || code.length > 2048) {
      if (flow.intent === "test" && user) await recordVerificationFailure(user.id, "provider_error");
      return await fail("provider_error", destination);
    }

    const cfg = await readGoogleProviderConfig();
    if (!cfg || providerFingerprint(cfg) !== flow.configFingerprint) return await fail("config_changed", destination);

    let identity: VerifiedGoogleIdentity;
    try {
      const configuration = await getProviderConfiguration(cfg);
      identity = await completeAuthorization(configuration, { cfg, code, state, iss: params.get("iss"), nonce: flow.nonce, codeVerifier: flow.codeVerifier, ...(flow.intent === "test" ? {} : { invitedEmail: hasInvitedAccount }), ...(flow.intent === "reauth" ? { maxAge: 0 } : {}) });
    } catch (error) {
      const failure = error instanceof OidcFailure ? error : new OidcFailure("provider_unreachable");
      if (flow.intent === "test" && user) await recordVerificationFailure(user.id, failure.code);
      else await audit({ actorId: user?.id ?? null, action: "auth.sso_failed", resourceType: "account", resourceId: user?.id ?? null, details: { intent: flow.intent, reason: failure.code } });
      return await fail(failure.code, destination);
    }

    switch (flow.intent) {
      case "test": {
        // The verified identity is dropped here: it proves the configuration works and nothing more.
        await recordVerificationSuccess(user!.id, cfg);
        return redirect(req, withOutcome(destination, "ok"));
      }

      case "login": {
        let resolution = await resolveGoogleSignIn(identity);
        if (resolution.kind === "unregistered") {
          // New people are throttled separately from sign-ins: each one writes an account.
          const burst = await hitThrottle("registration:ip", clientIp(req), REGISTRATION_IP_LIMIT, 60 * 60);
          if (!burst.allowed) return redirect(req, SIGN_IN_FAILED);
          const outcome = await requestRegistration(identity);
          if (outcome.kind === "denied") {
            const reason = outcome.reason === "registration_closed" ? "no_matching_account" : outcome.reason === "domain_not_allowed" ? "registration_domain_not_allowed" : "registration_identity_conflict";
            resolution = { kind: "denied", reason, userId: null };
          } else {
            resolution = outcome.kind === "pending" ? { kind: "awaiting_approval", userId: 0 } : { kind: "rejected", userId: 0 };
          }
        }
        if (resolution.kind === "awaiting_approval" || resolution.kind === "rejected") {
          // Told apart so the person knows what happens next; no session, no cookie.
          await audit({ actorId: null, action: "auth.sso_failed", resourceType: "account", resourceId: resolution.userId || null, details: { intent: "login", reason: resolution.kind === "rejected" ? "registration_rejected" : "registration_pending" } });
          return redirect(req, resolution.kind === "rejected" ? "/login?status=rejected" : "/login?status=pending");
        }
        if (resolution.kind === "denied") {
          await audit({ actorId: null, action: "auth.sso_failed", resourceType: "account", resourceId: resolution.userId, details: { intent: "login", reason: resolution.reason satisfies DenyReason } });
          return redirect(req, SIGN_IN_FAILED);
        }
        if (resolution.kind === "link") {
          const token = await createLinkChallenge({ userId: resolution.user.id, subject: identity.subject, email: identity.email, hostedDomain: identity.hostedDomain });
          const res = redirect(req, "/login/link");
          setLinkChallengeCookie(res, token);
          return res;
        }
        const u = resolution.user;
        await createSession(u.id, u.sessionVersion, u.mustChangePassword, "google"); // fails closed: no cookie without its session row
        await touchIdentityLogin(resolution.identityId, new Date()).catch((error) => logAuthInfra("identity", error));
        await audit({ actorId: u.id, action: "auth.sso_login", resourceType: "account", resourceId: u.id, details: { provider: "google" } });
        return redirect(req, destination);
      }

      case "link": {
        const u = user!;
        if (!(await isGoogleOperational())) {
          const admin = hasPermission(u, "manage_settings") && (await getGoogleProviderState()).state === "verified";
          if (!admin) return await fail("not_allowed", destination);
        }
        try {
          await prisma.$transaction(async (tx) => {
            await linkIdentity(tx, { userId: u.id, provider: "google", subject: identity.subject, email: identity.email, now: new Date() });
            await recordSecurityEvent({ actorId: u.id, action: "auth.identity_linked", resourceType: "account", resourceId: u.id, details: { provider: "google", how: "signed_in" } }, tx);
          });
        } catch (error) {
          if (error instanceof IdentityConflictError) return await fail("identity_conflict", destination);
          throw error;
        }
        return redirect(req, withOutcome(destination, "ok", undefined, OUTCOME_KEY.link));
      }

      case "reauth": {
        const u = user!;
        const linked = await findIdentityForUser(u.id, "google");
        // The fresh login must be the SAME Google account that is linked; a different account proves nothing about this one.
        if (!linked || linked.subject !== identity.subject) {
          await audit({ actorId: u.id, action: "auth.sso_failed", resourceType: "account", resourceId: u.id, details: { intent: "reauth", reason: "different_account" } });
          return await fail("different_account", destination);
        }
        await markReauthenticated(flow.sessionId!);
        await audit({ actorId: u.id, action: "auth.reauthenticated", resourceType: "account", resourceId: u.id, details: { method: "google" } });
        return redirect(req, withOutcome(destination, "ok", undefined, OUTCOME_KEY.reauth));
      }
    }
  } catch (error) {
    logAuthInfra("oidc_callback", error);
    return await fail("unavailable");
  }
}
