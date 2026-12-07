import { createPrivateKey, type KeyObject } from "node:crypto";

// GitHub App credentials (App id, private key, webhook secret) are saved in Settings (the secrets encrypted at rest) or, as a fallback, set in the
// deployment environment (compose `environment:`, the untracked .env.production.local). A value saved in Settings wins. They are never returned
// by any route, never logged and never sent to the browser. Nothing in this file prints a value: an invalid one is reported by NAME only.
// The functions below are pure and read the environment object they are given; appConfig.ts merges in what is saved in Settings.

/** An environment as these readers see it: process.env, or a plain object in tests. */
export type EnvLike = Record<string, string | undefined>;

export type PrismAppCredentials = { appId: string; privateKey: KeyObject };

export type CredentialProblem = "app_id_missing" | "app_id_invalid" | "private_key_missing" | "private_key_invalid";

const APP_ID = /^[0-9]{1,12}$/;

/** The App id and signing key, or the NAME of what is wrong. The key is a base64-encoded PEM (PKCS#1 or PKCS#8, as GitHub issues it). */
export function readAppCredentials(env: EnvLike = process.env): { ok: true; creds: PrismAppCredentials } | { ok: false; problem: CredentialProblem } {
  const appId = env.PRISM_GITHUB_APP_ID?.trim();
  if (!appId) return { ok: false, problem: "app_id_missing" };
  if (!APP_ID.test(appId)) return { ok: false, problem: "app_id_invalid" };
  const b64 = env.PRISM_GITHUB_APP_PRIVATE_KEY_B64?.trim();
  if (!b64) return { ok: false, problem: "private_key_missing" };
  try {
    const pem = Buffer.from(b64, "base64").toString("utf8");
    if (!/-----BEGIN (RSA )?PRIVATE KEY-----/.test(pem)) return { ok: false, problem: "private_key_invalid" };
    const privateKey = createPrivateKey(pem);
    if (privateKey.asymmetricKeyType !== "rsa") return { ok: false, problem: "private_key_invalid" };
    return { ok: true, creds: { appId, privateKey } };
  } catch {
    return { ok: false, problem: "private_key_invalid" };
  }
}

/**
 * The webhook secrets accepted right now: the current one and, only during a rotation, the previous one. A secret shorter than 16 characters
 * is treated as not configured (a short secret is guessable). Empty list = webhooks cannot be verified, so none is accepted.
 */
export function readWebhookSecrets(env: EnvLike = process.env): string[] {
  return [env.PRISM_GITHUB_WEBHOOK_SECRET, env.PRISM_GITHUB_WEBHOOK_SECRET_PREVIOUS].map((s) => s?.trim() ?? "").filter((s) => s.length >= WEBHOOK_SECRET_MIN);
}

export type ConfigStatus = {
  appId: boolean;
  privateKey: boolean;
  webhookSecret: boolean;
};

/** Which of the three deployment values are usable, as booleans only (safe to show an administrator). */
export function configStatus(env: EnvLike = process.env): ConfigStatus {
  const c = readAppCredentials(env);
  return {
    appId: c.ok || (c.problem !== "app_id_missing" && c.problem !== "app_id_invalid"),
    privateKey: c.ok,
    webhookSecret: readWebhookSecrets(env).length > 0,
  };
}

/** What is saved in Settings (empty or missing = nothing saved). */
export type SavedAppValues = { appId?: string; privateKeyB64?: string; webhookSecret?: string };

/** The environment with the values saved in Settings laid over it: Settings wins, the environment is the fallback. Pure. */
export function withSavedValues(env: EnvLike, saved: SavedAppValues): EnvLike {
  const out = { ...env };
  if (saved.appId?.trim()) out.PRISM_GITHUB_APP_ID = saved.appId;
  if (saved.privateKeyB64?.trim()) out.PRISM_GITHUB_APP_PRIVATE_KEY_B64 = saved.privateKeyB64;
  if (saved.webhookSecret?.trim()) out.PRISM_GITHUB_WEBHOOK_SECRET = saved.webhookSecret;
  return out;
}

/**
 * What a person pastes into Settings as the private key: the .pem text as GitHub issues it, that text base64-encoded on one line, or a .pem whose line
 * breaks were lost on the way (spaces, a literal "\n", quotes around it, one long line). Returns the base64 form that is stored, or null when it is not a
 * usable RSA private key.
 */
export function normalisePrivateKey(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  const pem = /-----BEGIN ((?:RSA )?PRIVATE KEY)-----([\s\S]*?)-----END \1-----/.exec(text);
  let b64: string;
  if (pem) {
    // Rebuild a clean PEM from the body alone: drop whitespace, literal "\n" and quotes, then wrap at 64 characters as OpenSSL expects.
    const body = pem[2].replace(/\\n|\\r|["'\s]/g, "");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) return null;
    b64 = Buffer.from(`-----BEGIN ${pem[1]}-----\n${body.match(/.{1,64}/g)!.join("\n")}\n-----END ${pem[1]}-----\n`, "utf8").toString("base64");
  } else {
    b64 = text.replace(/["'\s]/g, "");
  }
  return readAppCredentials({ PRISM_GITHUB_APP_ID: "1", PRISM_GITHUB_APP_PRIVATE_KEY_B64: b64 }).ok ? b64 : null;
}

export const WEBHOOK_SECRET_MIN = 16;
export const APP_ID_PATTERN = APP_ID;
