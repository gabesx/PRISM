import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Authenticated encryption for the secret settings (API tokens) at rest.
 *
 * AES-256-GCM from node:crypto — no dependency. Ciphertext is stored as
 *
 *   enc:v1:<iv-b64>:<tag-b64>:<ciphertext-b64>
 *
 * The `enc:v1:` prefix makes stored values self-describing, so `decryptSecret`
 * can pass through values written before encryption existed. That is what lets
 * the migration be lazy: plaintext rows keep working and get encrypted the next
 * time they are written, and the backfill script can be run whenever.
 *
 * GCM rather than CBC so a tampered value fails loudly on decrypt instead of
 * yielding garbage that gets sent to GitHub as a credential.
 *
 * The key comes from SETTINGS_ENCRYPTION_KEY. Losing it does not corrupt
 * anything structural — the tokens simply have to be re-entered in Settings.
 */

const PREFIX = "enc:v1:";

function keyFor(): Buffer {
  const raw = process.env.SETTINGS_ENCRYPTION_KEY;
  if (!raw || raw.length < 16) {
    throw new Error(
      "SETTINGS_ENCRYPTION_KEY is not set (or is shorter than 16 chars) — required to store API tokens."
    );
  }
  // Accept any passphrase length; SHA-256 gives the 32 bytes AES-256 needs.
  return createHash("sha256").update(raw).digest();
}

export function isEncryptionConfigured(): boolean {
  const raw = process.env.SETTINGS_ENCRYPTION_KEY;
  return typeof raw === "string" && raw.length >= 16;
}

export function isEncrypted(value: string): boolean {
  return value.startsWith(PREFIX);
}

export function encryptSecret(plain: string): string {
  if (plain === "") return ""; // empty means "not configured" — nothing to hide
  const iv = randomBytes(12); // 96-bit nonce, the GCM standard
  const cipher = createCipheriv("aes-256-gcm", keyFor(), iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
}

/**
 * Decrypt a stored secret. Values without the marker are returned unchanged —
 * they predate encryption. A value that IS marked but fails to decrypt throws,
 * because silently returning a broken token would surface as a confusing 401
 * from GitHub rather than as the key/rotation problem it actually is.
 */
export function decryptSecret(stored: string): string {
  if (!isEncrypted(stored)) return stored;
  const [ivB64, tagB64, dataB64] = stored.slice(PREFIX.length).split(":");
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error("Stored secret is malformed (expected enc:v1:<iv>:<tag>:<data>).");
  }
  const decipher = createDecipheriv("aes-256-gcm", keyFor(), Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64")),
    decipher.final(),
  ]).toString("utf8");
}
