import { describe, expect, it } from "vitest";
import { configStatus, readAppCredentials, readWebhookSecrets } from "./config";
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
