import * as client from "openid-client";
import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTVerifyGetKey } from "jose";
import { GOOGLE_SCOPES, type GoogleProviderConfig } from "@/lib/oidc/googleConfig";

/**
 * The authorization-code-with-PKCE protocol against Google, and the checks on what comes back. Pure with respect to the
 * application: no database, no session, no user. Its output, a VerifiedGoogleIdentity, is an in-memory result that nothing here
 * stores and that grants no access to anything by itself.
 *
 * What is checked, and by whom:
 *  - state, nonce, PKCE verifier, `iss`/`aud`/`exp`/`iat` claims, and a successful token exchange: openid-client.
 *  - THE ID TOKEN'S SIGNATURE: here, with jose, against the provider's published keys, RS256 only. openid-client does not do
 *    this for a token received straight from the token endpoint (OpenID Connect Core allows skipping it over TLS), and it is
 *    cheap defence in depth to not rely on that. A token with correct claims and a bad signature is refused here.
 *  - issuer and audience again, from the verified payload; `azp` when there is more than one audience; `sub`; `email`;
 *    `email_verified === true` (a string "true" is not accepted); and the hosted-domain policy.
 * The claims used are those of the VERIFIED payload, not the library's parse.
 */

export type OidcFailureCode =
  | "provider_error"
  | "provider_unreachable"
  | "token_exchange_failed"
  | "id_token_invalid"
  | "signature_invalid"
  | "subject_missing"
  | "email_missing"
  | "email_unverified"
  | "hosted_domain_missing"
  | "domain_not_allowed";

/** A failure with a code from a closed list. The message is the code: nothing the provider said is carried along. */
export class OidcFailure extends Error {
  constructor(readonly code: OidcFailureCode) {
    super(code);
    this.name = "OidcFailure";
  }
}

export type VerifiedGoogleIdentity = Readonly<{
  /** Google's stable account identifier. The ONLY durable identity: never the email, never `hd`. */
  subject: string;
  email: string;
  emailVerified: true;
  hostedDomain: string | null;
  name: string | null;
  issuedAt: Date;
  /** When the user last authenticated at Google (present when a recent authentication was required). */
  authTime: Date | null;
}>;

export function buildAuthorizationRequest(
  config: client.Configuration,
  p: { redirectUri: string; state: string; nonce: string; codeVerifier: string; prompt: "select_account" | "login"; maxAge?: number }
): Promise<URL> {
  return client.calculatePKCECodeChallenge(p.codeVerifier).then((challenge) =>
    client.buildAuthorizationUrl(config, {
      redirect_uri: p.redirectUri,
      scope: GOOGLE_SCOPES,
      response_type: "code",
      state: p.state,
      nonce: p.nonce,
      code_challenge: challenge,
      code_challenge_method: "S256",
      prompt: p.prompt,
      ...(p.maxAge !== undefined ? { max_age: String(p.maxAge) } : {}),
    })
  );
}

const CLOCK_TOLERANCE_SECONDS = 60;
const MAX_SUBJECT_LENGTH = 255;
const MAX_TOKEN_LIFETIME_SECONDS = 24 * 60 * 60;

const emailDomain = (email: string) => email.slice(email.lastIndexOf("@") + 1).toLowerCase();

/** Verify a raw ID token and apply the identity policy. `getKey` supplies the provider's keys (remote JWKS in production). */
export async function verifyIdToken(
  idToken: string,
  p: { issuer: string; clientId: string; getKey: JWTVerifyGetKey; allowedDomains: string[]; allowedEmails?: readonly string[]; invitedEmail?: (email: string) => Promise<boolean>; now?: Date; expectedNonce?: string; requireAuthTimeWithinSeconds?: number }
): Promise<VerifiedGoogleIdentity> {
  let payload;
  try {
    ({ payload } = await jwtVerify(idToken, p.getKey, {
      issuer: p.issuer,
      audience: p.clientId,
      algorithms: ["RS256"], // never "none", never HS*: the key set is public and must not be usable as an HMAC secret
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      ...(p.now ? { currentDate: p.now } : {}),
    }));
  } catch (error) {
    if (error instanceof joseErrors.JWSSignatureVerificationFailed || error instanceof joseErrors.JWKSNoMatchingKey || error instanceof joseErrors.JWKSMultipleMatchingKeys) throw new OidcFailure("signature_invalid");
    if (error instanceof joseErrors.JOSEError) throw new OidcFailure("id_token_invalid");
    throw new OidcFailure("provider_unreachable"); // the key set could not be fetched
  }

  // jose checks `exp` and `nbf` but not `iat`: a token claiming to be issued in the future, or to live for days, is not one Google
  // minted (its tokens last about an hour). Both bounds are enforced here.
  const nowMs = (p.now ?? new Date()).getTime();
  if (typeof payload.iat !== "number" || typeof payload.exp !== "number") throw new OidcFailure("id_token_invalid");
  if (payload.iat * 1000 > nowMs + CLOCK_TOLERANCE_SECONDS * 1000) throw new OidcFailure("id_token_invalid");
  if (payload.exp - payload.iat > MAX_TOKEN_LIFETIME_SECONDS) throw new OidcFailure("id_token_invalid");
  if (p.expectedNonce !== undefined && payload.nonce !== p.expectedNonce) throw new OidcFailure("id_token_invalid");
  const aud = payload.aud;
  if (Array.isArray(aud) && aud.length > 1 && payload.azp !== p.clientId) throw new OidcFailure("id_token_invalid");
  if (payload.azp !== undefined && payload.azp !== p.clientId) throw new OidcFailure("id_token_invalid");

  // A recent authentication was demanded (reauthentication): the token must PROVE one happened, inside the window and not in the future.
  let authTime: Date | null = null;
  if (typeof payload.auth_time === "number") authTime = new Date(payload.auth_time * 1000);
  if (p.requireAuthTimeWithinSeconds !== undefined) {
    if (authTime === null) throw new OidcFailure("id_token_invalid");
    const age = nowMs - authTime.getTime();
    if (age > (p.requireAuthTimeWithinSeconds + CLOCK_TOLERANCE_SECONDS) * 1000 || age < -CLOCK_TOLERANCE_SECONDS * 1000) throw new OidcFailure("id_token_invalid");
  }

  const sub = payload.sub;
  if (typeof sub !== "string" || sub === "" || sub.length > MAX_SUBJECT_LENGTH) throw new OidcFailure("subject_missing");
  const rawEmail = payload.email;
  if (typeof rawEmail !== "string" || !/^[^\s@]+@[^\s@]+$/.test(rawEmail)) throw new OidcFailure("email_missing");
  if (payload.email_verified !== true) throw new OidcFailure("email_unverified");

  const email = rawEmail.trim().toLowerCase();
  const hd = typeof payload.hd === "string" && payload.hd !== "" ? payload.hd.trim().toLowerCase() : null;
  if (p.allowedDomains.length > 0) {
    // With a domain restriction, BOTH must hold: the email is at an allowed domain AND Google vouches (hd) that the account
    // belongs to an allowed Workspace. `hd` is required because a consumer Google account can hold an address at a company
    // domain; only a Workspace account carries `hd`.
    //
    // One exception: an address OUTSIDE every allowed domain that an administrator already invited (an active account holds it)
    // is not blocked. Google has verified that address, and sign-in still needs that account; an address at an allowed domain
    // never gets this exception, so the `hd` rule above keeps protecting company addresses.
    const inDomain = p.allowedDomains.includes(emailDomain(email));
    // An address an administrator listed by name (Allowed accounts) is treated like an invited one: Google has verified it, it is outside every allowed domain.
    const listed = !inDomain && (p.allowedEmails ?? []).includes(email);
    const invited = listed || (!inDomain && p.invitedEmail ? await p.invitedEmail(email) : false);
    if (!invited) {
      if (hd === null) throw new OidcFailure("hosted_domain_missing");
      if (!p.allowedDomains.includes(hd) || !inDomain) throw new OidcFailure("domain_not_allowed");
    }
  }

  return Object.freeze({
    subject: sub,
    email,
    emailVerified: true as const,
    hostedDomain: hd,
    name: typeof payload.name === "string" ? payload.name.slice(0, 200) : null,
    issuedAt: new Date((payload.iat ?? 0) * 1000),
    authTime,
  });
}

function mapGrantError(error: unknown): OidcFailure {
  const e = error as { name?: string; code?: string; cause?: { name?: string } } | null;
  if (error instanceof OidcFailure) return error;
  if (e?.name === "ResponseBodyError") return new OidcFailure("token_exchange_failed"); // the token endpoint refused (bad/used code, PKCE mismatch)
  if (e?.name === "AbortError" || e?.name === "TimeoutError" || (error instanceof TypeError && /fetch failed/i.test(error.message)) || e?.cause?.name === "TimeoutError") return new OidcFailure("provider_unreachable");
  return new OidcFailure("id_token_invalid"); // nonce/state/issuer/audience/expiry mismatches and malformed tokens
}

/**
 * Exchange the authorization code and return the verified identity. `currentUrl` is built from the CONFIGURED redirect URI plus
 * the code and state the browser returned (never from the request's own Host).
 */
export async function completeAuthorization(
  config: client.Configuration,
  p: {
    cfg: GoogleProviderConfig;
    code: string;
    state: string;
    /**
     * The `iss` parameter of the redirect back, exactly as the browser brought it (RFC 9207). Google advertises that it sends one,
     * and the library then REQUIRES it and compares it to the issuer: leaving it out fails every real sign-in.
     */
    iss?: string | null;
    /** The state this client sent; the response must carry the same one. Defaults to `state` (the callback has already matched it to a flow). */
    expectedState?: string;
    nonce: string;
    codeVerifier: string;
    /** Reauthentication: the user must have authenticated at Google within this many seconds. */
    maxAge?: number;
    /** Whether an active account was invited at this address (lets it past the domain restriction when outside the allowed domains). */
    invitedEmail?: (email: string) => Promise<boolean>;
    /** Test seam for the key set; the default fetches it from the discovered `jwks_uri`. */
    getKey?: JWTVerifyGetKey;
  }
): Promise<VerifiedGoogleIdentity> {
  const callback = new URL(p.cfg.redirectUri);
  callback.searchParams.set("code", p.code);
  callback.searchParams.set("state", p.state);
  if (p.iss) callback.searchParams.set("iss", p.iss.slice(0, 200));

  let idToken: string | undefined;
  try {
    const tokens = await client.authorizationCodeGrant(config, callback, { pkceCodeVerifier: p.codeVerifier, expectedState: p.expectedState ?? p.state, expectedNonce: p.nonce, idTokenExpected: true, ...(p.maxAge !== undefined ? { maxAge: p.maxAge } : {}) });
    idToken = tokens.id_token;
  } catch (error) {
    throw mapGrantError(error);
  }
  if (!idToken) throw new OidcFailure("id_token_invalid");

  const meta = config.serverMetadata();
  if (!meta.jwks_uri || !meta.issuer) throw new OidcFailure("provider_unreachable");
  const getKey = p.getKey ?? createRemoteJWKSet(new URL(meta.jwks_uri), { timeoutDuration: 8000 });
  return verifyIdToken(idToken, { issuer: meta.issuer, clientId: p.cfg.clientId, getKey, allowedDomains: p.cfg.allowedDomains, allowedEmails: p.cfg.allowedEmails ?? [], ...(p.invitedEmail ? { invitedEmail: p.invitedEmail } : {}), expectedNonce: p.nonce, ...(p.maxAge !== undefined ? { requireAuthTimeWithinSeconds: p.maxAge } : {}) });
}
