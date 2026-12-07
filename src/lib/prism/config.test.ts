import { describe, expect, it } from "vitest";
import { configStatus, normalisePrivateKey, readAppCredentials, readWebhookSecrets, withSavedValues } from "./config";
import { b64, PKCS1_PEM, PKCS8_PEM } from "./testKeys";

const env = (o: Record<string, string | undefined>) => o as NodeJS.ProcessEnv;

describe("readAppCredentials", () => {
  it("accepts a PKCS#1 key (what GitHub issues) and a PKCS#8 key, both base64-encoded", () => {
    for (const pem of [PKCS1_PEM, PKCS8_PEM]) {
      const r = readAppCredentials(env({ PRISM_GITHUB_APP_ID: "123456", PRISM_GITHUB_APP_PRIVATE_KEY_B64: b64(pem) }));
      expect(r.ok).toBe(true);
    }
  });
  it("names what is wrong, never echoing a value", () => {
    expect(readAppCredentials(env({}))).toEqual({ ok: false, problem: "app_id_missing" });
    expect(readAppCredentials(env({ PRISM_GITHUB_APP_ID: "abc" }))).toEqual({ ok: false, problem: "app_id_invalid" });
    expect(readAppCredentials(env({ PRISM_GITHUB_APP_ID: "1" }))).toEqual({ ok: false, problem: "private_key_missing" });
    expect(readAppCredentials(env({ PRISM_GITHUB_APP_ID: "1", PRISM_GITHUB_APP_PRIVATE_KEY_B64: b64("not a key") }))).toEqual({ ok: false, problem: "private_key_invalid" });
    expect(readAppCredentials(env({ PRISM_GITHUB_APP_ID: "1", PRISM_GITHUB_APP_PRIVATE_KEY_B64: b64("-----BEGIN PRIVATE KEY-----\nbm9wZQ==\n-----END PRIVATE KEY-----") }))).toEqual({ ok: false, problem: "private_key_invalid" });
  });
});

describe("readWebhookSecrets", () => {
  it("returns the current secret and, during a rotation, the previous one; a short secret counts as not set", () => {
    expect(readWebhookSecrets(env({ PRISM_GITHUB_WEBHOOK_SECRET: "a-long-enough-secret-1" }))).toEqual(["a-long-enough-secret-1"]);
    expect(readWebhookSecrets(env({ PRISM_GITHUB_WEBHOOK_SECRET: "a-long-enough-secret-1", PRISM_GITHUB_WEBHOOK_SECRET_PREVIOUS: "the-previous-secret-22" }))).toHaveLength(2);
    expect(readWebhookSecrets(env({ PRISM_GITHUB_WEBHOOK_SECRET: "short" }))).toEqual([]);
    expect(readWebhookSecrets(env({}))).toEqual([]);
  });
});

describe("configStatus", () => {
  it("is booleans only: nothing that could carry a secret", () => {
    const s = configStatus(env({ PRISM_GITHUB_APP_ID: "9", PRISM_GITHUB_APP_PRIVATE_KEY_B64: b64(PKCS1_PEM), PRISM_GITHUB_WEBHOOK_SECRET: "a-long-enough-secret-1" }));
    expect(s).toEqual({ appId: true, privateKey: true, webhookSecret: true });
    expect(JSON.stringify(s)).not.toMatch(/PRIVATE|secret-1/);
    expect(configStatus(env({}))).toEqual({ appId: false, privateKey: false, webhookSecret: false });
  });
});

describe("withSavedValues: what is saved in Settings wins, the environment is the fallback", () => {
  const fromEnv = { PRISM_GITHUB_APP_ID: "111", PRISM_GITHUB_APP_PRIVATE_KEY_B64: b64(PKCS1_PEM), PRISM_GITHUB_WEBHOOK_SECRET: "environment-secret-1" };
  it("uses the saved value over the environment one, per value", () => {
    const e = withSavedValues(env(fromEnv), { appId: "222", webhookSecret: "saved-webhook-secret-1" });
    const c = readAppCredentials(e);
    expect(c.ok && c.creds.appId).toBe("222");
    expect(readWebhookSecrets(e)).toEqual(["saved-webhook-secret-1"]);
  });
  it("falls back to the environment for anything not saved (empty counts as not saved)", () => {
    const e = withSavedValues(env(fromEnv), { appId: "", privateKeyB64: "  ", webhookSecret: undefined });
    const c = readAppCredentials(e);
    expect(c.ok && c.creds.appId).toBe("111");
    expect(readWebhookSecrets(e)).toEqual(["environment-secret-1"]);
  });
  it("works with nothing in the environment at all: the whole App can live in Settings", () => {
    const e = withSavedValues(env({}), { appId: "7", privateKeyB64: b64(PKCS1_PEM), webhookSecret: "saved-webhook-secret-1" });
    expect(configStatus(e)).toEqual({ appId: true, privateKey: true, webhookSecret: true });
  });
  it("does not change the environment it was given", () => {
    const original = env({ ...fromEnv });
    withSavedValues(original, { appId: "999" });
    expect(original.PRISM_GITHUB_APP_ID).toBe("111");
  });
});

describe("normalisePrivateKey", () => {
  it("takes the .pem text as GitHub issues it, with Windows line endings too, and returns the stored base64 form", () => {
    for (const pem of [PKCS1_PEM, PKCS8_PEM, PKCS1_PEM.replace(/\n/g, "\r\n")]) {
      const stored = normalisePrivateKey(pem);
      expect(stored).not.toBeNull();
      expect(readAppCredentials(env({ PRISM_GITHUB_APP_ID: "1", PRISM_GITHUB_APP_PRIVATE_KEY_B64: stored! })).ok).toBe(true);
    }
  });
  it("takes the base64 one-liner too, even broken across lines", () => {
    const one = b64(PKCS1_PEM);
    expect(normalisePrivateKey(one)).toBe(one);
    expect(normalisePrivateKey(one.replace(/(.{60})/g, "$1\n"))).toBe(one);
  });
  it("repairs a .pem whose line breaks were lost on the way: spaces, literal \\n, quotes, one long line", () => {
    const lines = PKCS1_PEM.trim().split("\n");
    const variants = [
      lines.join(" "), // newlines became spaces
      lines.join("\\n"), // literal backslash-n, as in an env file
      `"${lines.join("\\n")}"`, // the same, quoted
      lines[0] + lines.slice(1, -1).join("") + lines[lines.length - 1], // body on one line, no breaks at all
      `\n\n  ${PKCS1_PEM}  \n`, // stray blank lines and indentation
    ];
    for (const v of variants) {
      const stored = normalisePrivateKey(v);
      expect(stored, v.slice(0, 50)).not.toBeNull();
      expect(readAppCredentials(env({ PRISM_GITHUB_APP_ID: "1", PRISM_GITHUB_APP_PRIVATE_KEY_B64: stored! })).ok).toBe(true);
    }
  });
  it("refuses anything that is not a usable RSA private key, and an empty value", () => {
    for (const bad of ["", "   ", "hello", "-----BEGIN PUBLIC KEY-----\nMIIB\n-----END PUBLIC KEY-----", "-----BEGIN RSA PRIVATE KEY-----\nnot base64 at all!\n-----END RSA PRIVATE KEY-----", b64("not a key"), "-----BEGIN PRIVATE KEY-----\nbm9wZQ==\n-----END PRIVATE KEY-----"]) expect(normalisePrivateKey(bad), bad).toBeNull();
  });
});
