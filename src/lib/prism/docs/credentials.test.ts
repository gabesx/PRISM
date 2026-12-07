import { beforeEach, describe, expect, it, vi } from "vitest";

// The saved client ID/secret, read from the settings rows (a stand-in for the database), and THE callback URL builder.
const rows: { key: string; value: string }[] = [];
vi.mock("@/lib/db", () => ({ prisma: { setting: { findMany: async () => rows } } }));
process.env.SETTINGS_ENCRYPTION_KEY = "a-long-enough-encryption-key-0123";

const { encryptSecret } = await import("@/lib/secretBox");
const { buildCallbackUrl, requestOriginOf, credentialState, DOCS_CALLBACK_PATH, DOCS_CLIENT_ID_KEY, DOCS_CLIENT_SECRET_KEY, loadDocsAuthConfig } = await import("./credentials");
const save = (id: unknown, secretPlain: string | null, secretStored?: string) => {
  rows.length = 0;
  if (id !== undefined) rows.push({ key: DOCS_CLIENT_ID_KEY, value: JSON.stringify(id) });
  if (secretPlain !== null) rows.push({ key: DOCS_CLIENT_SECRET_KEY, value: JSON.stringify(secretStored ?? encryptSecret(secretPlain)) });
};
beforeEach(() => {
  process.env.SETTINGS_ENCRYPTION_KEY = "a-long-enough-encryption-key-0123";
  rows.length = 0;
});

describe("loadDocsAuthConfig", () => {
  it("returns the credentials once both are saved and readable (the secret is decrypted only here)", async () => {
    save("Iv1.abcdef123456", "s3cret-value");
    expect(await loadDocsAuthConfig()).toEqual({ ok: true, config: { clientId: "Iv1.abcdef123456", clientSecret: "s3cret-value" } });
  });
  it("names each problem with a fixed code", async () => {
    expect(await loadDocsAuthConfig()).toEqual({ ok: false, problem: "client_id_missing" });
    save("Iv1.abcdef123456", null);
    expect(await loadDocsAuthConfig()).toEqual({ ok: false, problem: "client_secret_missing" });
    save("not valid!", "s");
    expect(await loadDocsAuthConfig()).toEqual({ ok: false, problem: "client_id_invalid" });
    save("   ", "s");
    expect(await loadDocsAuthConfig()).toEqual({ ok: false, problem: "client_id_missing" });
    save("Iv1.abcdef123456", "");
    expect(await loadDocsAuthConfig()).toEqual({ ok: false, problem: "client_secret_missing" });
  });
  it("a secret that cannot be decrypted (key changed, value damaged) is 'unreadable', and nothing about why leaks", async () => {
    save("Iv1.abcdef123456", "s3cret-value");
    process.env.SETTINGS_ENCRYPTION_KEY = "a-different-encryption-key-9876543210";
    const r = await loadDocsAuthConfig();
    expect(r).toEqual({ ok: false, problem: "client_secret_unreadable" });
    expect(JSON.stringify(r)).not.toMatch(/s3cret|auth|tag|decrypt/i);
    save("Iv1.abcdef123456", "x", "enc:v1:AAAA:BBBB:CCCC");
    expect(await loadDocsAuthConfig()).toEqual({ ok: false, problem: "client_secret_unreadable" });
  });
  it("without the encryption key nothing is usable, and that is reported first", async () => {
    save("Iv1.abcdef123456", "s3cret-value");
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    expect(await loadDocsAuthConfig()).toEqual({ ok: false, problem: "encryption_key_missing" });
    expect((await credentialState()).encryptionKey).toBe(false);
  });
  it("credentialState never contains a value", async () => {
    save("Iv1.abcdef123456", "s3cret-value");
    expect(JSON.stringify(await credentialState())).not.toMatch(/s3cret|Iv1/);
  });
  it("never logs (no console output while reading, including for an unreadable secret)", async () => {
    const spies = (["log", "warn", "error", "info"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    save("Iv1.abcdef123456", "s3cret-value", "enc:v1:AAAA:BBBB:CCCC");
    await loadDocsAuthConfig();
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    spies.forEach((s) => s.mockRestore());
  });
});

describe("buildCallbackUrl: one builder for the status, the authorization request and the code exchange", () => {
  const env = (o: Record<string, string>) => o as unknown as NodeJS.ProcessEnv;
  it("prefers APP_PUBLIC_URL, even when the request arrives on a different internal origin", () => {
    const r = buildCallbackUrl("http://127.0.0.1:3000", env({ APP_PUBLIC_URL: "https://performance.tailcbaf64.ts.net" }));
    expect(r).toEqual({ ok: true, url: `https://performance.tailcbaf64.ts.net${DOCS_CALLBACK_PATH}`, source: "app_public_url" });
    expect(buildCallbackUrl("http://web:3000", env({ APP_PUBLIC_URL: "https://performance.tailcbaf64.ts.net/" }))).toMatchObject({ url: `https://performance.tailcbaf64.ts.net${DOCS_CALLBACK_PATH}` });
  });
  it("uses the request origin only when APP_PUBLIC_URL is unset (or blank)", () => {
    expect(buildCallbackUrl("https://site.example", env({}))).toEqual({ ok: true, url: `https://site.example${DOCS_CALLBACK_PATH}`, source: "request_origin" });
    expect(buildCallbackUrl("https://site.example", env({ APP_PUBLIC_URL: "   " }))).toMatchObject({ source: "request_origin" });
    expect(buildCallbackUrl("http://localhost:3000", env({}))).toMatchObject({ ok: true });
  });
  it("set but invalid is a setup error, never a silent fallback to the request origin", () => {
    for (const bad of ["http://performance.example", "https://performance.example/app", "https://u:p@performance.example", "https://performance.example/?x=1", "not a url", "ftp://performance.example"]) {
      expect(buildCallbackUrl("https://site.example", env({ APP_PUBLIC_URL: bad })), bad).toEqual({ ok: false, problem: "public_url_invalid" });
    }
  });
  it("neither a published address nor a usable request origin: a setup error, and a plain-http foreign origin is not trusted", () => {
    expect(buildCallbackUrl(null, env({}))).toEqual({ ok: false, problem: "origin_unavailable" });
    expect(buildCallbackUrl("http://internal.example:3000", env({}))).toEqual({ ok: false, problem: "origin_unavailable" });
    expect(buildCallbackUrl("garbage", env({}))).toEqual({ ok: false, problem: "origin_unavailable" });
  });
});

describe("requestOriginOf: the one way the request origin is read", () => {
  const h = (o: Record<string, string>) => ({ get: (k: string) => o[k.toLowerCase()] ?? null });
  it("reads the forwarded host and protocol, else the Host header, so a proxy's public origin wins over an internal one", () => {
    expect(requestOriginOf(h({ "x-forwarded-host": "performance.example", "x-forwarded-proto": "https", host: "web:3000" }))).toBe("https://performance.example");
    expect(requestOriginOf(h({ host: "127.0.0.1:3188" }))).toBe("http://127.0.0.1:3188");
    expect(requestOriginOf(h({ host: "localhost:3000" }))).toBe("http://localhost:3000");
    expect(requestOriginOf(h({ host: "site.example" }))).toBe("https://site.example");
    expect(requestOriginOf(h({ "x-forwarded-host": "a.example, b.example", "x-forwarded-proto": "https, http" }))).toBe("https://a.example");
  });
  it("refuses anything that is not a plain host, or a protocol other than http(s)", () => {
    for (const bad of [{}, { host: "" }, { host: "evil.example/path" }, { host: "a b" }, { host: "u@evil.example" }, { host: "x.example", "x-forwarded-proto": "javascript" }] as Record<string, string>[]) expect(requestOriginOf(h(bad)), JSON.stringify(bad)).toBeNull();
  });
  it("feeds the builder identically for the status page, the authorization request and the exchange", () => {
    const headers = h({ host: "127.0.0.1:3188" });
    const a = buildCallbackUrl(requestOriginOf(headers), {} as unknown as NodeJS.ProcessEnv);
    const b = buildCallbackUrl(requestOriginOf(headers), {} as unknown as NodeJS.ProcessEnv);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ ok: true, url: `http://127.0.0.1:3188${DOCS_CALLBACK_PATH}` });
  });
});
