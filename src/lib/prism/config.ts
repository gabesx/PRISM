import { createPrivateKey, type KeyObject } from "node:crypto";

// GitHub App credentials come from the DEPLOYMENT ENVIRONMENT only (compose `environment:`, secrets in the untracked .env.production.local).
// They are never stored in the database, never returned by any route, never logged and never sent to the browser. Nothing in this file
// prints a value: an invalid one is reported by NAME only.

export type PrismAppCredentials = { appId: string; privateKey: KeyObject };

export type CredentialProblem = "app_id_missing" | "app_id_invalid" | "private_key_missing" | "private_key_invalid";

const APP_ID = /^[0-9]{1,12}$/;

/** The App id and signing key, or the NAME of what is wrong. The key is a base64-encoded PEM (PKCS#1 or PKCS#8, as GitHub issues it). */
export function readAppCredentials(env: NodeJS.ProcessEnv = process.env): { ok: true; creds: PrismAppCredentials } | { ok: false; problem: CredentialProblem } {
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
export function readWebhookSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  return [env.PRISM_GITHUB_WEBHOOK_SECRET, env.PRISM_GITHUB_WEBHOOK_SECRET_PREVIOUS].map((s) => s?.trim() ?? "").filter((s) => s.length >= 16);
}

export type ConfigStatus = {
  appId: boolean;
  privateKey: boolean;
  webhookSecret: boolean;
};

/** Which of the three deployment values are usable, as booleans only (safe to show an administrator). */
export function configStatus(env: NodeJS.ProcessEnv = process.env): ConfigStatus {
  const c = readAppCredentials(env);
  return {
    appId: c.ok || (c.problem !== "app_id_missing" && c.problem !== "app_id_invalid"),
    privateKey: c.ok,
    webhookSecret: readWebhookSecrets(env).length > 0,
  };
}
