import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  decryptSecret,
  encryptSecret,
  isEncrypted,
  isEncryptionConfigured,
} from "@/lib/secretBox";

const KEY = "a-test-passphrase-long-enough";
const original = process.env.SETTINGS_ENCRYPTION_KEY;

beforeEach(() => {
  process.env.SETTINGS_ENCRYPTION_KEY = KEY;
});
afterEach(() => {
  if (original === undefined) delete process.env.SETTINGS_ENCRYPTION_KEY;
  else process.env.SETTINGS_ENCRYPTION_KEY = original;
});

describe("isEncryptionConfigured", () => {
  it("requires a key of at least 16 characters", () => {
    expect(isEncryptionConfigured()).toBe(true);
    process.env.SETTINGS_ENCRYPTION_KEY = "short";
    expect(isEncryptionConfigured()).toBe(false);
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    expect(isEncryptionConfigured()).toBe(false);
  });
});

describe("encrypt / decrypt round trip", () => {
  it("recovers the original value", () => {
    const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    expect(decryptSecret(encryptSecret(token))).toBe(token);
  });

  it("handles unicode and long values", () => {
    const value = "sk-🔐-" + "x".repeat(4000);
    expect(decryptSecret(encryptSecret(value))).toBe(value);
  });

  it("never emits the plaintext in the stored form", () => {
    const token = "super-secret-token";
    const stored = encryptSecret(token);
    expect(stored).not.toContain(token);
    expect(isEncrypted(stored)).toBe(true);
  });

  // A fresh nonce per call means the same token encrypts differently every
  // time, so equal ciphertexts cannot be used to spot reused credentials.
  it("produces different ciphertext for the same input", () => {
    expect(encryptSecret("same")).not.toBe(encryptSecret("same"));
  });

  it("passes an empty value through untouched", () => {
    expect(encryptSecret("")).toBe("");
    expect(isEncrypted("")).toBe(false);
  });
});

describe("decryptSecret — compatibility and tampering", () => {
  // This is what makes the migration lazy rather than a hard cutover.
  it("returns pre-encryption plaintext unchanged", () => {
    expect(decryptSecret("legacy-plaintext-token")).toBe("legacy-plaintext-token");
  });

  it("throws when the ciphertext has been tampered with", () => {
    const stored = encryptSecret("token");
    const [prefix, v, iv, tag, data] = stored.split(":");
    const flipped = Buffer.from(data, "base64");
    flipped[0] ^= 0xff;
    const tampered = [prefix, v, iv, tag, flipped.toString("base64")].join(":");
    expect(() => decryptSecret(tampered)).toThrow();
  });

  it("throws when the auth tag does not match", () => {
    const stored = encryptSecret("token");
    const parts = stored.split(":");
    parts[3] = Buffer.alloc(16).toString("base64");
    expect(() => decryptSecret(parts.join(":"))).toThrow();
  });

  it("throws on a malformed encrypted value", () => {
    expect(() => decryptSecret("enc:v1:only-one-part")).toThrow(/malformed/i);
  });

  it("throws when decrypting with the wrong key", () => {
    const stored = encryptSecret("token");
    process.env.SETTINGS_ENCRYPTION_KEY = "a-different-passphrase-here";
    expect(() => decryptSecret(stored)).toThrow();
  });

  it("throws when no key is configured", () => {
    const stored = encryptSecret("token");
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    expect(() => decryptSecret(stored)).toThrow(/SETTINGS_ENCRYPTION_KEY/);
    expect(() => encryptSecret("x")).toThrow(/SETTINGS_ENCRYPTION_KEY/);
  });
});
