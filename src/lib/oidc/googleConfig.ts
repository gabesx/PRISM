import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { encryptSecret, isEncryptionConfigured } from "@/lib/secretBox";
import { getAllSettings, invalidateSettingsSnapshot } from "@/lib/settings";
import {
  effectivePasswordEnabled,
  readAuthConfig,
  validateAuthConfigValue,
} from "@/lib/config/authConfig";
import { recordSecurityEvent } from "@/lib/audit/security";
import { parseIsoUtc } from "@/lib/isoTime";

/**
 * Configuration and verification state of the Google provider.
 *
 * Fixed by the code, not by an administrator: the issuer (so discovery cannot be pointed at another host) and the scopes.
 * Set by an administrator: the OAuth client ID, the client secret (write-only, encrypted at rest, never returned) and the allowed
 * domains. Set by the deployment: the public URL of the app, from which the redirect URI is built; it is never taken from a
 * request's Host header, which a client controls.
 *
 * "Verified" means a real Google sign-in, started by a signed-in administrator, completed under exactly this configuration.
 * It is tied to a FINGERPRINT of the configuration (issuer, client ID, secret, redirect URI, allowed domains): change any of
 * them and the verification no longer matches, and saving a change clears it outright. A verification also ages out
 * (VERIFICATION_MAX_AGE_DAYS), so "verified once, long ago" is not mistaken for "works now".
 */

export const GOOGLE_ISSUER = "https://accounts.google.com";
export const GOOGLE_SCOPES = "openid email profile";
export const FLOW_TTL_MS = 10 * 60 * 1000;
export const VERIFICATION_MAX_AGE_DAYS = 30;
const VERIFICATION_MAX_AGE_MS = VERIFICATION_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
export const CALLBACK_PATH = "/api/auth/google/callback";

/** Google OAuth client IDs look like 123456789012-abc123def456.apps.googleusercontent.com. */
export const CLIENT_ID_PATTERN =
  /^[A-Za-z0-9._-]{1,120}\.apps\.googleusercontent\.com$/;

/**
 * The origin the app is published at (APP_PUBLIC_URL), or null when unset or unsafe: it must be https (http only for localhost),
 * a bare origin with no credentials, path, query or fragment.
 */
export function appPublicUrl(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const raw = env.APP_PUBLIC_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local))
      return null;
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.pathname !== "/" && url.pathname !== "")
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function googleRedirectUri(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const origin = appPublicUrl(env);
  return origin ? `${origin}${CALLBACK_PATH}` : null;
}

export type GoogleProviderConfig = {
  clientId: string;
  clientSecret: string;
  allowedDomains: string[];
  /** Individual accounts outside the allowed domains. Not part of the fingerprint: changing it never needs a re-verification. */
  allowedEmails?: string[];
  redirectUri: string;
};

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Everything the provider's behaviour depends on, hashed. The secret contributes only through its own hash. */
export function providerFingerprint(cfg: GoogleProviderConfig): string {
  return sha256(
    JSON.stringify({
      v: 1,
      issuer: GOOGLE_ISSUER,
      clientId: cfg.clientId,
      redirectUri: cfg.redirectUri,
      secret: sha256(cfg.clientSecret),
      domains: [...cfg.allowedDomains].sort(),
    }),
  );
}

/** The complete configuration, or null if anything needed to make a request is missing. The secret is decrypted here, in memory. */
export async function readGoogleProviderConfig(): Promise<GoogleProviderConfig | null> {
  const [cfg, all] = await Promise.all([readAuthConfig(), getAllSettings()]);
  const clientId = cfg["auth.google.client_id"];
  const secret = all["auth.google.client_secret"];
  const redirectUri = googleRedirectUri();
  if (!clientId || typeof secret !== "string" || !secret || !redirectUri)
    return null;
  return {
    clientId,
    clientSecret: secret,
    allowedDomains: cfg["auth.allowed_domains"],
    allowedEmails: cfg["auth.allowed_emails"],
    redirectUri,
  };
}

export type ProviderStateName =
  "unconfigured" | "configured" | "verified" | "stale" | "failed";
export type ProviderState = {
  state: ProviderStateName;
  /** Why it is stale or what is missing, in plain codes. */
  reason: "configuration_changed" | "verification_expired" | null;
  missing: ("client_id" | "client_secret" | "public_url")[];
  clientId: string;
  secretSaved: boolean;
  allowedDomains: string[];
  allowedEmails: string[];
  redirectUri: string | null;
  verifiedAt: string | null;
  verifiedBy: number | null;
  verificationExpiresAt: string | null;
  lastFailure: { at: string; code: string } | null;
  warnings: string[];
};

export async function getGoogleProviderState(
  now: Date = new Date(),
): Promise<ProviderState> {
  const [cfg, all] = await Promise.all([readAuthConfig(), getAllSettings()]);
  const clientId = cfg["auth.google.client_id"];
  const secretSaved =
    typeof all["auth.google.client_secret"] === "string" &&
    all["auth.google.client_secret"] !== "";
  const redirectUri = googleRedirectUri();
  const missing: ProviderState["missing"] = [];
  if (!clientId) missing.push("client_id");
  if (!secretSaved) missing.push("client_secret");
  if (!redirectUri) missing.push("public_url");
  const allowedDomains = cfg["auth.allowed_domains"];
  const warnings: string[] = [];
  if (allowedDomains.length === 0) {
    warnings.push(
      "No allowed domains are set: any Google account may attempt to sign in. It still cannot enter an account it is not linked to, but you should restrict this to your organisation's domain(s).",
    );
  }

  const verifiedAt = parseIsoUtc(cfg["auth.google.verified_at"]);
  const failedAt = parseIsoUtc(cfg["auth.google.last_test_failed_at"]);
  const base = {
    reason: null as ProviderState["reason"],
    missing,
    clientId,
    secretSaved,
    allowedDomains,
    allowedEmails: cfg["auth.allowed_emails"],
    redirectUri,
    verifiedAt: verifiedAt?.toISOString() ?? null,
    verifiedBy: cfg["auth.google.verified_by"],
    verificationExpiresAt: verifiedAt
      ? new Date(verifiedAt.getTime() + VERIFICATION_MAX_AGE_MS).toISOString()
      : null,
    lastFailure: failedAt
      ? {
          at: failedAt.toISOString(),
          code: cfg["auth.google.last_test_failure"] ?? "unknown",
        }
      : null,
    warnings,
  };
  if (missing.length > 0) return { ...base, state: "unconfigured" };

  const full = (await readGoogleProviderConfig())!;
  const matches =
    verifiedAt !== null &&
    cfg["auth.google.verified_fingerprint"] === providerFingerprint(full);
  const failedSince =
    failedAt !== null &&
    (verifiedAt === null || failedAt.getTime() > verifiedAt.getTime());
  if (failedSince) return { ...base, state: "failed" };
  if (verifiedAt && !matches)
    return { ...base, state: "stale", reason: "configuration_changed" };
  if (
    verifiedAt &&
    now.getTime() - verifiedAt.getTime() > VERIFICATION_MAX_AGE_MS
  )
    return { ...base, state: "stale", reason: "verification_expired" };
  if (verifiedAt) return { ...base, state: "verified" };
  return { ...base, state: "configured" };
}

const VERIFICATION_KEYS = [
  "auth.google.verified_at",
  "auth.google.verified_fingerprint",
  "auth.google.verified_by",
  "auth.google.last_test_failed_at",
  "auth.google.last_test_failure",
];

const jsonSetting = (
  tx: Prisma.TransactionClient,
  key: string,
  value: unknown,
) =>
  tx.setting.upsert({
    where: { key },
    update: { value: JSON.stringify(value) },
    create: { key, value: JSON.stringify(value) },
  });

export type SaveGoogleConfigResult =
  | { ok: true; changed: string[]; verificationReset: boolean }
  | { ok: false; status: 403 | 422 | 503; errors: Record<string, string> };

/**
 * Save the provider configuration. A change to the client ID, the secret or the allowed domains clears any verification (and
 * any recorded test failure) IN THE SAME TRANSACTION as the change, so there is never a moment where the new configuration
 * carries the old configuration's "verified". The secret is write-only: omit it (or send nothing) to keep the saved one. The
 * audit rows hold the client ID and domains, and only the fact that the secret changed.
 */
export async function saveGoogleProviderConfig(input: {
  actorId: number;
  clientId?: string;
  clientSecret?: string;
  allowedDomains?: unknown;
  allowedEmails?: unknown;
  confirmed: boolean;
}): Promise<SaveGoogleConfigResult> {
  const errors: Record<string, string> = {};
  const next: {
    clientId?: string;
    clientSecret?: string;
    allowedDomains?: string[];
    allowedEmails?: string[];
  } = {};
  if (input.clientId !== undefined) {
    const id = typeof input.clientId === "string" ? input.clientId.trim() : "";
    if (id !== "" && !CLIENT_ID_PATTERN.test(id))
      errors.clientId =
        "That does not look like a Google OAuth client ID (it ends in .apps.googleusercontent.com).";
    else next.clientId = id;
  }
  if (input.clientSecret !== undefined && input.clientSecret !== "") {
    const secret = input.clientSecret;
    if (
      typeof secret !== "string" ||
      secret.length < 10 ||
      secret.length > 256 ||
      /[\s\u0000-\u001f\u007f]/.test(secret)
    )
      errors.clientSecret =
        "The client secret must be 10 to 256 characters with no spaces.";
    else next.clientSecret = secret;
  }
  if (input.allowedDomains !== undefined) {
    const checked = validateAuthConfigValue(
      "auth.allowed_domains",
      input.allowedDomains,
    );
    if (!checked.ok)
      errors.allowedDomains =
        "Allowed domains must be valid domain names like example.com (no wildcards, no addresses).";
    else next.allowedDomains = checked.value as string[];
  }
  if (input.allowedEmails !== undefined) {
    const checked = validateAuthConfigValue("auth.allowed_emails", input.allowedEmails);
    if (!checked.ok) errors.allowedEmails = "Allowed accounts must be valid email addresses like name@example.com (no wildcards, at most 200).";
    else next.allowedEmails = checked.value as string[];
  }
  if (Object.keys(errors).length > 0) return { ok: false, status: 422, errors };
  if (next.clientSecret !== undefined && !isEncryptionConfigured()) {
    return {
      ok: false,
      status: 503,
      errors: {
        clientSecret:
          "SETTINGS_ENCRYPTION_KEY is not configured, so a secret cannot be saved securely.",
      },
    };
  }

  const [cfg, all] = await Promise.all([readAuthConfig(), getAllSettings()]);
  const secretNow =
    typeof all["auth.google.client_secret"] === "string"
      ? (all["auth.google.client_secret"] as string)
      : "";
  const changed: string[] = [];
  if (
    next.clientId !== undefined &&
    next.clientId !== cfg["auth.google.client_id"]
  )
    changed.push("clientId");
  if (next.clientSecret !== undefined && next.clientSecret !== secretNow)
    changed.push("clientSecret");
  if (
    next.allowedDomains !== undefined &&
    JSON.stringify(next.allowedDomains) !==
      JSON.stringify(cfg["auth.allowed_domains"])
  )
    changed.push("allowedDomains");
  if (next.allowedEmails !== undefined && JSON.stringify(next.allowedEmails) !== JSON.stringify(cfg["auth.allowed_emails"]))
    changed.push("allowedEmails");
  // The allowed accounts only widen who may arrive; they are not part of the provider fingerprint, so they never switch Google off or clear verification.
  const resets = changed.some((c) => c !== "allowedEmails");
  if (changed.length === 0)
    return { ok: true, changed: [], verificationReset: false };
  if (!input.confirmed)
    return {
      ok: false,
      status: 403,
      errors: { _: "This change needs to be confirmed." },
    };

  const hadVerificationState =
    resets &&
    VERIFICATION_KEYS.some((k) => all[k] !== undefined && all[k] !== null);
  const wasEnabled = resets && cfg["auth.google_enabled"] === true;
  // Changing the provider switches Google off. If Email & password is off too, that would leave no sign-in method at all.
  if (wasEnabled && !effectivePasswordEnabled(cfg))
    return {
      ok: false,
      status: 422,
      errors: {
        _: "Changing the Google settings switches Google sign-in off, and Email & password is off too. Turn Email & password on first, then change these settings. Nothing was changed.",
      },
    };
  const { assertAdminAccessPath, AdminLockoutError } =
    await import("@/lib/adminAccess"); // adminAccess imports this module
  try {
    await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // Changing the provider switches Google off until it is verified and enabled again (a re-verification must never quietly turn
      // sign-in back on), and a change of the allowed domains can strand administrators who sign in only with Google: refuse that
      // here, atomically, before anything is written.
      await assertAdminAccessPath(tx, [], {
        ...(hadVerificationState || wasEnabled ? { googleEnabled: false } : {}),
        ...(changed.includes("allowedDomains")
          ? { allowedDomains: next.allowedDomains }
          : {}),
      });
      if (wasEnabled) {
        await jsonSetting(tx, "auth.google_enabled", false);
        await recordSecurityEvent(
          {
            actorId: input.actorId,
            action: "auth.provider_disabled",
            resourceType: "auth_provider",
            resourceId: "google",
            details: { because: "provider_changed" },
          },
          tx,
        );
      }
      if (changed.includes("clientId"))
        await jsonSetting(tx, "auth.google.client_id", next.clientId);
      if (changed.includes("allowedDomains"))
        await jsonSetting(tx, "auth.allowed_domains", next.allowedDomains);
      if (changed.includes("allowedEmails"))
        await jsonSetting(tx, "auth.allowed_emails", next.allowedEmails);
      if (changed.includes("clientSecret"))
        await jsonSetting(
          tx,
          "auth.google.client_secret",
          encryptSecret(next.clientSecret!),
        );
      if (hadVerificationState)
        await tx.setting.deleteMany({
          where: { key: { in: VERIFICATION_KEYS } },
        });
      await recordSecurityEvent(
        {
          actorId: input.actorId,
          action: "auth.provider_configured",
          resourceType: "auth_provider",
          resourceId: "google",
          before: {
            client_id: cfg["auth.google.client_id"],
            allowed_domains: cfg["auth.allowed_domains"],
            allowed_emails: cfg["auth.allowed_emails"],
          },
          after: {
            client_id: next.clientId ?? cfg["auth.google.client_id"],
            allowed_domains: next.allowedDomains ?? cfg["auth.allowed_domains"],
            allowed_emails: next.allowedEmails ?? cfg["auth.allowed_emails"],
          },
          details: {
            changed,
            client_secret_changed: changed.includes("clientSecret"),
          },
        },
        tx,
      );
      if (hadVerificationState) {
        await recordSecurityEvent(
          {
            actorId: input.actorId,
            action: "auth.provider_verification_reset",
            resourceType: "auth_provider",
            resourceId: "google",
            details: { because: changed },
          },
          tx,
        );
      }
    });
  } catch (error) {
    if (error instanceof AdminLockoutError)
      return {
        ok: false,
        status: 422,
        errors: {
          _: "That would leave no administrator able to sign in. Nothing was changed.",
        },
      };
    throw error;
  }
  invalidateSettingsSnapshot();
  return { ok: true, changed, verificationReset: hadVerificationState };
}

/** A real Google sign-in completed under `config`, started by `adminId`. Written only by the callback. */
export async function recordVerificationSuccess(
  adminId: number,
  config: GoogleProviderConfig,
  now: Date = new Date(),
): Promise<void> {
  await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await jsonSetting(tx, "auth.google.verified_at", now.toISOString());
    await jsonSetting(
      tx,
      "auth.google.verified_fingerprint",
      providerFingerprint(config),
    );
    await jsonSetting(tx, "auth.google.verified_by", adminId);
    await tx.setting.deleteMany({
      where: {
        key: {
          in: [
            "auth.google.last_test_failed_at",
            "auth.google.last_test_failure",
          ],
        },
      },
    });
    await recordSecurityEvent(
      {
        actorId: adminId,
        action: "auth.provider_verified",
        resourceType: "auth_provider",
        resourceId: "google",
        details: { verified_at: now.toISOString() },
      },
      tx,
    );
  });
  invalidateSettingsSnapshot();
}

/** A test sign-in failed: remember the reason code (an enum, never a message from the provider) so the admin can see it. */
export async function recordVerificationFailure(
  adminId: number | null,
  code: string,
  now: Date = new Date(),
): Promise<void> {
  await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await jsonSetting(tx, "auth.google.last_test_failed_at", now.toISOString());
    await jsonSetting(tx, "auth.google.last_test_failure", code);
    await recordSecurityEvent(
      {
        actorId: adminId,
        action: "auth.sso_failed",
        resourceType: "auth_provider",
        resourceId: "google",
        details: { intent: "test", reason: code },
      },
      tx,
    );
  });
  invalidateSettingsSnapshot();
}

/** Emergency off-switch in the environment, independent of the database and the settings page: no Google sign-in of any kind. */
export const ssoKilled = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.AUTH_SSO_DISABLED === "1";

/**
 * Is Google sign-in actually available to people right now? All of: not killed by the environment; switched on in settings; the
 * configuration is complete; and a verification exists whose fingerprint matches the CURRENT configuration (so a change that was
 * not re-verified turns Google off by itself). Age and a later failed TEST do not switch a running installation off: freshness
 * is a condition for turning it ON (see googleEnableBlockers), not for keeping it running.
 */
export async function isGoogleOperational(): Promise<boolean> {
  if (ssoKilled()) return false;
  const cfg = await readAuthConfig();
  if (!cfg["auth.google_enabled"]) return false;
  const full = await readGoogleProviderConfig();
  if (!full) return false;
  return (
    parseIsoUtc(cfg["auth.google.verified_at"]) !== null &&
    cfg["auth.google.verified_fingerprint"] === providerFingerprint(full)
  );
}

/**
 * Why Google cannot be switched on right now (empty = it can): the provider must be VERIFIED (fresh, matching this configuration,
 * and not failed since), and the administrator who verified it must still be an active admin with their own Google identity linked,
 * so the path has been walked end to end by a real administrator who will be able to sign in through it.
 */
export async function googleEnableBlockers(
  now: Date = new Date(),
): Promise<string[]> {
  const blockers: string[] = [];
  if (ssoKilled())
    blockers.push(
      "Google sign-in is switched off by the server's environment (AUTH_SSO_DISABLED).",
    );
  const state = await getGoogleProviderState(now);
  if (state.state === "unconfigured")
    blockers.push(
      "Finish configuring the provider (client ID, client secret and the public URL).",
    );
  else if (state.state !== "verified") {
    blockers.push(
      state.state === "stale"
        ? "The provider's verification is out of date: run the test sign-in again."
        : state.state === "failed"
          ? "The last test sign-in failed: fix the cause and run it again."
          : "Run the test sign-in to verify the provider.",
    );
  } else {
    const witness =
      state.verifiedBy === null
        ? null
        : await prisma.user.findFirst({
            where: {
              id: state.verifiedBy,
              role: "admin",
              isActive: true,
              deletedAt: null,
              status: "active",
            },
            select: { id: true },
          });
    if (!witness)
      blockers.push(
        "The administrator who verified the provider is no longer an active administrator: verify it again.",
      );
    else if (
      !(await prisma.userIdentity.findFirst({
        where: { userId: witness.id, provider: "google" },
        select: { id: true },
      }))
    ) {
      blockers.push(
        "The administrator who verified the provider has not connected their own Google account yet (My account): connect it, so the sign-in path is proven for someone who can use it.",
      );
    }
  }
  return blockers;
}
