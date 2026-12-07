import { prisma } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/secretBox";

// Externally configurable values surfaced in the Settings UI.
// Stored as JSON in the `settings` table. The API tokens in
// SECRET_SETTING_KEYS are encrypted at rest (see secretBox.ts); ops flags
// remain env-only.
export const SETTING_DEFAULTS: Record<string, unknown> = {
  // PRISM (GitHub integration). OFF until switched on in Settings > PRISM Integration: while off, pages say so, APIs and the webhook answer 404 and
  // nothing is fetched. The account is the one GitHub organisation/user whose App installation is trusted. The App id, key and webhook secret are env-only.
  "prism.enabled": false,
  "prism.github.account_login": "",
  "prism.sync_enabled": false, // pull request synchronisation; also needs the read permissions on the installation
  // PRISM GitHub Docs: the GitHub App's OAuth client (per-person "Connect GitHub"). The secret is encrypted at rest.
  "prism.docs.client_id": "",
  "prism.docs.client_secret": "",
  "prism.docs.user_link_enabled": false,
};

/** Keys never returned to clients; write-only via the settings API. */
export const SECRET_SETTING_KEYS = ["prism.docs.client_secret"];

const CACHE_VERSION_KEY = "performance.cache_version";

// Short-lived in-process snapshot of the settings table. A single request
// reads settings several times (config, Jira creds, cache version), each a
// DB round-trip; settings change rarely, so serve them from memory for a few
// seconds. Writes invalidate the local copy immediately; other instances
// converge within the TTL.
const SETTINGS_TTL_MS = 15_000;
const shared = globalThis as unknown as { settingsSnapshot?: { at: number; data: Record<string, unknown> } | null };

async function loadSettings(): Promise<Record<string, unknown>> {
  const snapshot = shared.settingsSnapshot;
  if (snapshot && Date.now() - snapshot.at < SETTINGS_TTL_MS) {
    return snapshot.data;
  }
  const rows = await prisma.setting.findMany();
  const out: Record<string, unknown> = { ...SETTING_DEFAULTS };
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.value);
      // Decrypt secrets on the way out so every consumer (getJiraCreds, the
      // GitHub client) keeps reading plain strings and never has to
      // know values are encrypted at rest. Rows written before encryption are
      // returned unchanged — decryptSecret passes through unmarked values.
      if (SECRET_SETTING_KEYS.includes(row.key) && typeof parsed === "string") {
        try {
          out[row.key] = decryptSecret(parsed);
        } catch (error) {
          // A wrong or missing key must not hand a corrupt token to Jira —
          // degrade to "not configured", which reads as a disabled integration.
          // warn, not error: this is a handled, recovered-from condition (the
          // operator just needs to re-enter the token), not an app failure —
          // console.error gets forwarded to Next's dev overlay as if it were.
          // Only the key name is logged: the error text says how decryption failed, which is nobody's business but the operator's.
          void error;
          console.warn(`[settings] could not decrypt ${row.key} — treating as not configured`);
          out[row.key] = "";
        }
      } else {
        out[row.key] = parsed;
      }
    } catch {
      // keep default for corrupt value
    }
  }
  shared.settingsSnapshot = { at: Date.now(), data: out };
  return out;
}

export function invalidateSettingsSnapshot(): void {
  shared.settingsSnapshot = null;
}

export async function getSetting<T = unknown>(key: string): Promise<T> {
  return (await loadSettings())[key] as T;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  // Secrets are encrypted before they are serialized, so the ciphertext is what
  // lands in the `value` column. Everything else stores plain JSON.
  const toStore =
    SECRET_SETTING_KEYS.includes(key) && typeof value === "string" && value !== ""
      ? encryptSecret(value)
      : value;
  const encoded = JSON.stringify(toStore);
  await prisma.setting.upsert({
    where: { key },
    update: { value: encoded },
    create: { key, value: encoded },
  });
  invalidateSettingsSnapshot();
}

export async function getAllSettings(): Promise<Record<string, unknown>> {
  // shallow copy — callers mutate the result (e.g. token redaction)
  return { ...(await loadSettings()) };
}

export async function getCacheVersion(): Promise<number> {
  const parsed = Number((await loadSettings())[CACHE_VERSION_KEY]);
  return Number.isFinite(parsed) ? parsed : 1;
}

// PRD §9 — invalidation = bump the global version, never enumerate keys.
export async function bumpCacheVersion(): Promise<number> {
  const next = (await getCacheVersion()) + 1;
  await setSetting(CACHE_VERSION_KEY, next);
  return next;
}
