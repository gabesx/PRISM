import { getSetting } from "@/lib/settings";
import { configStatus, type EnvLike, readAppCredentials, readWebhookSecrets, withSavedValues, type SavedAppValues } from "./config";

// The GitHub App credentials as the running server sees them: what is saved in Settings (App id, private key, webhook secret; the last two are
// encrypted at rest and write-only) laid over the deployment environment, which stays as the fallback. Every caller that needs credentials
// goes through here, so a value saved in Settings takes effect without a restart (within the settings cache time).

export const APP_ID_KEY = "prism.github.app_id";
export const PRIVATE_KEY_KEY = "prism.github.private_key";
export const WEBHOOK_SECRET_KEY = "prism.github.webhook_secret";

const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** What is saved in Settings. A settings read that fails counts as nothing saved, so the environment fallback still works. */
export async function savedAppValues(): Promise<SavedAppValues> {
  const read = (k: string) => getSetting<unknown>(k).then(text, () => "");
  const [appId, privateKeyB64, webhookSecret] = await Promise.all([read(APP_ID_KEY), read(PRIVATE_KEY_KEY), read(WEBHOOK_SECRET_KEY)]);
  return { appId, privateKeyB64, webhookSecret };
}

const merged = async (env: EnvLike) => withSavedValues(env, await savedAppValues());

export const loadAppCredentials = async (env: EnvLike = process.env) => readAppCredentials(await merged(env));
export const loadWebhookSecrets = async (env: EnvLike = process.env) => readWebhookSecrets(await merged(env));
export const loadConfigStatus = async (env: EnvLike = process.env) => configStatus(await merged(env));
