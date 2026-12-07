import * as client from "openid-client";
import { GOOGLE_ISSUER, type GoogleProviderConfig, providerFingerprint } from "@/lib/oidc/googleConfig";

/**
 * The one place the provider is reached for discovery. Everything above this line takes a `Configuration`, so a test can supply
 * one built against a local mock provider (by mocking THIS module); nothing at run time, no environment variable and no setting,
 * can point the issuer anywhere but Google.
 */

const REQUEST_TIMEOUT_MS = 8000;
const CACHE_MS = 10 * 60 * 1000;
const cache = new Map<string, { at: number; config: client.Configuration }>();

/** Every request the library makes is bounded in time: a slow or hanging provider cannot hold a request open. */
const boundedFetch: client.CustomFetch = (url, options) => fetch(url, { ...(options as unknown as RequestInit), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

export async function getProviderConfiguration(cfg: GoogleProviderConfig): Promise<client.Configuration> {
  const key = providerFingerprint(cfg);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.config;
  const config = await client.discovery(new URL(GOOGLE_ISSUER), cfg.clientId, cfg.clientSecret, client.ClientSecretPost(cfg.clientSecret), { [client.customFetch]: boundedFetch });
  cache.set(key, { at: Date.now(), config });
  return config;
}

export function forgetProviderConfigurations(): void {
  cache.clear();
}
