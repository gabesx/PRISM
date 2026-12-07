import { describe, expect, it } from "vitest";
import { REDACTED, changedFields, redactValue, redactedJson } from "./redact";

describe("redactValue — by key", () => {
  it.each([
    "password", "newPassword", "passwordHash", "client_secret", "auth.google.client_secret", "access_token", "refresh_token",
    "id_token", "Authorization", "cookie", "session_token", "sessionId", "api_key", "apiKey", "credentials", "code_verifier",
    "nonce", "jwt", "bearer", "privateKey", "signature",
  ])("drops %s whatever it holds", (key) => {
    expect(redactValue({ [key]: "innocuous" })).toEqual({ [key]: REDACTED });
  });

  it("keeps ordinary fields, including session policy numbers an auditor needs to see", () => {
    expect(redactValue({ "session.idle_minutes": 30, role: "user", email: "a@b.c" })).toEqual({
      "session.idle_minutes": 30,
      role: "user",
      email: "a@b.c",
    });
  });

  it("keeps a boolean or number flag under a password/token-ish key, but never a string", () => {
    expect(redactValue({ "auth.password_enabled": false, max_attempts: 5 })).toEqual({ "auth.password_enabled": false, max_attempts: 5 });
    expect(redactValue({ password_enabled: "hunter2" })).toEqual({ password_enabled: REDACTED });
  });

  it("redacts nested and in-array objects", () => {
    expect(redactValue({ a: { b: [{ token: "x", ok: 1 }] } })).toEqual({ a: { b: [{ token: REDACTED, ok: 1 }] } });
  });
});

describe("redactValue — by value", () => {
  const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxIn0", "abcdefghijk"].join("."); // assembled, so the file holds no token-shaped literal
  it.each([
    ["a JWT", jwt],
    ["a bearer header", "Bearer abcdef0123456789"],
    ["encrypted settings", "enc:v1:aaa:bbb:ccc"],
    ["a PEM key", "-----BEGIN RSA PRIVATE KEY-----\nabc"],
    ["a GitHub token", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["a Google client secret", "GOCSPX-abcdefghijklmnop"],
  ])("drops %s even under an innocent key", (_n, value) => {
    expect(redactValue({ note: value, list: [value] })).toEqual({ note: REDACTED, list: [REDACTED] });
  });
});

describe("redactValue — bounds", () => {
  it("truncates long strings, deep nesting and wide objects", () => {
    expect((redactValue("x".repeat(2000)) as string).length).toBeLessThan(600);
    let deep: unknown = "leaf";
    for (let i = 0; i < 20; i++) deep = { n: deep };
    expect(JSON.stringify(redactValue(deep))).toContain("[truncated]");
    const wide = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(redactValue(wide) as object)).toHaveLength(50);
    expect(redactValue(Array.from({ length: 500 }, (_, i) => i)) as unknown[]).toHaveLength(50);
  });

  it("never throws on awkward input", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => redactedJson(circular)).not.toThrow();
    expect(redactedJson(undefined)).toBeNull();
    expect(redactedJson(() => 1)).toBe(JSON.stringify("[unsupported]"));
  });
});

describe("changedFields", () => {
  it("returns only what differs, with null for added/removed keys", () => {
    expect(changedFields({ a: 1, b: 2, c: 3 }, { a: 1, b: 9, d: 4 })).toEqual({
      before: { b: 2, c: 3, d: null },
      after: { b: 9, c: null, d: 4 },
    });
  });
});
