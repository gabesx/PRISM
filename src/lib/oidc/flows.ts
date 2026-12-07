import { createHash, randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { decryptSecret, encryptSecret, isEncryptionConfigured } from "@/lib/secretBox";
import { FLOW_TTL_MS } from "@/lib/oidc/googleConfig";

/**
 * Short-lived, single-use, browser-bound state for one authorization request.
 *
 *  - SHORT-LIVED: expires FLOW_TTL_MS (10 min) after it starts; the database refuses anything over 15 minutes.
 *  - BOUND TO ONE BROWSER: the flow is looked up by the hash of the `state` AND the hash of a random "binder" that only the
 *    initiating browser holds (an HttpOnly cookie). A callback replayed in another browser (a forwarded link, a code an attacker
 *    obtained) has the state but not the binder, matches nothing, and does NOT burn the legitimate flow.
 *  - SINGLE-USE: `consume` is one atomic UPDATE ... WHERE consumed_at IS NULL ... RETURNING. Of any number of simultaneous
 *    callbacks, exactly one gets the row. It is consumed BEFORE anything is exchanged with the provider, so a second attempt
 *    can never reach the token endpoint with the same code.
 *  - Only a hash of `state` and of the binder is stored; the PKCE verifier is stored encrypted (AES-256-GCM, secretBox).
 */

export type FlowIntent = "login" | "link" | "reauth" | "test";

export const STATE_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;
export const BINDER_PATTERN = /^[A-Za-z0-9_-]{40,64}$/;

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const utc = (d: Date) => d.toISOString();

export class OidcUnavailableError extends Error {
  constructor() {
    super("OIDC is not available on this installation.");
    this.name = "OidcUnavailableError";
  }
}

export type NewFlow = {
  intent: FlowIntent;
  state: string;
  nonce: string;
  codeVerifier: string;
  binder: string;
  configFingerprint: string;
  userId: number | null;
  sessionId: string | null;
  nextPath: string;
};

/** At most this many unfinished flows per user: starting more discards the oldest, so the table cannot be filled by repeated starts. */
const MAX_OPEN_PER_USER = 5;

export async function createFlow(input: NewFlow, now: Date = new Date()): Promise<{ id: string }> {
  if (!isEncryptionConfigured()) throw new OidcUnavailableError(); // the verifier must never be stored in the clear
  const id = randomUUID();
  if (input.userId !== null) {
    const open = await prisma.oidcFlow.findMany({ where: { userId: input.userId, consumedAt: null, expiresAt: { gt: now } }, orderBy: { createdAt: "desc" }, select: { id: true } });
    const surplus = open.slice(MAX_OPEN_PER_USER - 1).map((f) => f.id);
    if (surplus.length > 0) await prisma.oidcFlow.deleteMany({ where: { id: { in: surplus } } });
  }
  await prisma.oidcFlow.create({
    data: {
      id,
      intent: input.intent,
      stateHash: sha256(input.state),
      nonce: input.nonce,
      codeVerifierEnc: encryptSecret(input.codeVerifier),
      binderHash: sha256(input.binder),
      configFingerprint: input.configFingerprint,
      userId: input.userId,
      sessionId: input.sessionId,
      nextPath: input.nextPath,
      createdAt: now,
      expiresAt: new Date(now.getTime() + FLOW_TTL_MS),
    },
  });
  return { id };
}

export type ConsumedFlow = {
  id: string;
  intent: FlowIntent;
  nonce: string;
  codeVerifier: string;
  configFingerprint: string;
  userId: number | null;
  sessionId: string | null;
  nextPath: string;
};

type Row = { id: string; intent: string; nonce: string; code_verifier_enc: string; config_fingerprint: string; user_id: number | null; session_id: string | null; next_path: string };

/** Take the flow, atomically, or nothing: unknown, wrong browser, already used, or expired are all the same answer. */
export async function consumeFlow(input: { state: string; binder: string }, now: Date = new Date()): Promise<ConsumedFlow | null> {
  if (!STATE_PATTERN.test(input.state) || !BINDER_PATTERN.test(input.binder)) return null;
  const stateHash = sha256(input.state);
  const binderHash = sha256(input.binder);
  const nowIso = utc(now);
  const rows = await prisma.$queryRaw<Row[]>`
    UPDATE oidc_flows
    SET consumed_at = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
    WHERE state_hash = ${stateHash}
      AND binder_hash = ${binderHash}
      AND consumed_at IS NULL
      AND expires_at > (${nowIso}::timestamptz AT TIME ZONE 'UTC')
    RETURNING id, intent, nonce, code_verifier_enc, config_fingerprint, user_id, session_id, next_path`;
  const r = rows[0];
  if (!r) return null;
  let codeVerifier: string;
  try {
    codeVerifier = decryptSecret(r.code_verifier_enc);
  } catch {
    return null; // consumed, and unusable: the flow cannot proceed (e.g. the encryption key changed since it started)
  }
  return { id: r.id, intent: r.intent as FlowIntent, nonce: r.nonce, codeVerifier, configFingerprint: r.config_fingerprint, userId: r.user_id, sessionId: r.session_id, nextPath: r.next_path };
}

const HOUR = 60 * 60 * 1000;

/** Flows that can never matter again: expired or consumed more than an hour ago. Run by the hourly cron. */
export async function purgeOidcFlows(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - HOUR);
  const { count } = await prisma.oidcFlow.deleteMany({ where: { OR: [{ expiresAt: { lt: cutoff } }, { consumedAt: { lt: cutoff } }] } });
  return count;
}
