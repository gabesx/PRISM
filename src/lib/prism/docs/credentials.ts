import { prisma } from "@/lib/db";
import { decryptSecret, isEncryptionConfigured } from "@/lib/secretBox";

// GitHub Docs' own credentials: the PRISM GitHub App's OAuth client ID and secret, entered by an administrator in Settings > GitHub and saved through
// the ordinary settings API (the secret is encrypted at rest, masked in the page, and a blank field keeps it). This is the ONLY place they are read,
// and nothing here returns, logs or describes a secret or why a value could not be decrypted: a problem is a fixed code.

/** The origin the app is published at (APP_PUBLIC_URL), or null when unset or unsafe: https (http only for localhost), a bare origin. */
export function appPublicUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.APP_PUBLIC_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
    if (url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export const DOCS_CLIENT_ID_KEY = "prism.docs.client_id";
export const DOCS_CLIENT_SECRET_KEY = "prism.docs.client_secret";
export const DOCS_CALLBACK_PATH = "/api/prism/docs/connect/callback";

export type UserAuthConfig = { clientId: string; clientSecret: string };
export type CredentialProblem = "client_id_missing" | "client_id_invalid" | "client_secret_missing" | "client_secret_unreadable" | "encryption_key_missing";

const CLIENT_ID = /^[A-Za-z0-9._-]{8,64}$/;

export type CredentialState = {
  clientId: "missing" | "invalid" | "set";
  clientSecret: "missing" | "unreadable" | "set";
  encryptionKey: boolean;
};

/** Read the two saved values fresh from the database (not the settings snapshot), so a save takes effect immediately. */
async function readCredentials(): Promise<{ state: CredentialState; config: UserAuthConfig | null }> {
  const rows = await prisma.setting.findMany({ where: { key: { in: [DOCS_CLIENT_ID_KEY, DOCS_CLIENT_SECRET_KEY] } }, select: { key: true, value: true } });
  const raw = (key: string): unknown => {
    const row = rows.find((r) => r.key === key);
    if (!row) return "";
    try {
      return JSON.parse(row.value);
    } catch {
      return "";
    }
  };
  const idRaw = raw(DOCS_CLIENT_ID_KEY);
  const id = typeof idRaw === "string" ? idRaw.trim() : "";
  const clientId = id === "" ? "missing" : CLIENT_ID.test(id) ? "set" : "invalid";

  const encryptionKey = isEncryptionConfigured();
  const secRaw = raw(DOCS_CLIENT_SECRET_KEY);
  let secret = "";
  let clientSecret: CredentialState["clientSecret"] = "missing";
  if (typeof secRaw === "string" && secRaw !== "") {
    try {
      secret = decryptSecret(secRaw).trim();
      clientSecret = secret === "" ? "missing" : "set";
    } catch {
      clientSecret = "unreadable"; // wrong or missing encryption key, or a damaged value: the reason is deliberately not kept
    }
  }
  const state: CredentialState = { clientId, clientSecret, encryptionKey };
  return { state, config: clientId === "set" && clientSecret === "set" && encryptionKey ? { clientId: id, clientSecret: secret } : null };
}

export async function credentialState(): Promise<CredentialState> {
  return (await readCredentials()).state;
}

/** The usable credentials, or the first problem by name. */
export async function loadDocsAuthConfig(): Promise<{ ok: true; config: UserAuthConfig } | { ok: false; problem: CredentialProblem }> {
  const { state, config } = await readCredentials();
  if (config) return { ok: true, config };
  if (!state.encryptionKey) return { ok: false, problem: "encryption_key_missing" };
  if (state.clientId !== "set") return { ok: false, problem: state.clientId === "missing" ? "client_id_missing" : "client_id_invalid" };
  return { ok: false, problem: state.clientSecret === "unreadable" ? "client_secret_unreadable" : "client_secret_missing" };
}

/**
 * The origin a request arrived on, read the SAME way by the status page, the authorization request and the code exchange (so the three can never
 * disagree about it). Only used when APP_PUBLIC_URL is unset. Nothing here redirects anyone: GitHub accepts only a callback URL registered on the App.
 */
export function requestOriginOf(headers: { get(name: string): string | null }): string | null {
  const host = (headers.get("x-forwarded-host") ?? headers.get("host") ?? "").split(",")[0].trim();
  if (!host || /[\s/\\@]/.test(host)) return null;
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  const proto = (headers.get("x-forwarded-proto") ?? (local ? "http" : "https")).split(",")[0].trim();
  return proto === "https" || proto === "http" ? `${proto}://${host}` : null;
}

export type CallbackUrl = { ok: true; url: string; source: "app_public_url" | "request_origin" } | { ok: false; problem: "public_url_invalid" | "origin_unavailable" };

/**
 * THE callback URL builder: the admin status display, the authorization request and the code exchange all call this, so the three can never differ.
 * APP_PUBLIC_URL wins (a proxy or the Tailscale funnel may show the app an internal origin). The request origin is used only when APP_PUBLIC_URL
 * is unset; set but invalid (not https, has a path, ...) is a setup error, never a silent fallback.
 */
export function buildCallbackUrl(requestOrigin: string | null, env: NodeJS.ProcessEnv = process.env): CallbackUrl {
  if ((env.APP_PUBLIC_URL ?? "").trim() !== "") {
    const origin = appPublicUrl(env);
    return origin ? { ok: true, url: `${origin}${DOCS_CALLBACK_PATH}`, source: "app_public_url" } : { ok: false, problem: "public_url_invalid" };
  }
  try {
    const u = requestOrigin ? new URL(requestOrigin) : null;
    if (u && (u.protocol === "https:" || u.hostname === "localhost" || u.hostname === "127.0.0.1")) return { ok: true, url: `${u.origin}${DOCS_CALLBACK_PATH}`, source: "request_origin" };
  } catch {
    /* fall through */
  }
  return { ok: false, problem: "origin_unavailable" };
}
