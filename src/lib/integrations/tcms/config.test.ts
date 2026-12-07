import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readTcmsApiConfig, validateTcmsBaseUrl } from "./config";

const TOKEN = "tcms_" + "ab12".repeat(12);
const BASE = "https://te-portal.allofresh.com/tcms";

describe("readTcmsApiConfig", () => {
  it("is disabled, not an error, when nothing is set", () => {
    expect(readTcmsApiConfig({})).toEqual({ state: "disabled" });
    expect(readTcmsApiConfig({ TCMS_KEY: "  ", TCMS_API_BASE_URL: "" })).toEqual({ state: "disabled" });
  });

  it("reads a complete pair with the default timeout", () => {
    const r = readTcmsApiConfig({ TCMS_KEY: TOKEN, TCMS_API_BASE_URL: BASE + "/" });
    expect(r.state).toBe("ready");
    if (r.state === "ready") expect(r.config).toMatchObject({ baseUrl: BASE, timeoutMs: 15_000 });
  });

  it("a missing token is invalid and names the variable only", () => {
    const r = readTcmsApiConfig({ TCMS_API_BASE_URL: BASE });
    expect(r).toEqual({ state: "invalid", problems: ["TCMS_KEY is required when TCMS_API_BASE_URL is set"] });
  });

  it("a missing base URL is invalid", () => {
    const r = readTcmsApiConfig({ TCMS_KEY: TOKEN });
    expect(r).toEqual({ state: "invalid", problems: ["TCMS_API_BASE_URL is required when TCMS_KEY is set"] });
  });

  it("a malformed token is refused without echoing it", () => {
    const secret = "tcms_notHex_" + "z".repeat(40);
    const r = readTcmsApiConfig({ TCMS_KEY: secret, TCMS_API_BASE_URL: BASE });
    expect(r.state).toBe("invalid");
    expect(JSON.stringify(r)).not.toContain(secret);
  });

  it("bounds the timeout", () => {
    for (const bad of ["10", "999999", "1e3", "abc"]) expect(readTcmsApiConfig({ TCMS_KEY: TOKEN, TCMS_API_BASE_URL: BASE, TCMS_API_TIMEOUT_MS: bad }).state).toBe("invalid");
    const ok = readTcmsApiConfig({ TCMS_KEY: TOKEN, TCMS_API_BASE_URL: BASE, TCMS_API_TIMEOUT_MS: "5000" });
    expect(ok.state === "ready" && ok.config.timeoutMs === 5000).toBe(true);
  });

  it("redacts the token from every ordinary way a config gets printed", () => {
    const r = readTcmsApiConfig({ TCMS_KEY: TOKEN, TCMS_API_BASE_URL: BASE });
    if (r.state !== "ready") throw new Error("expected ready");
    expect(r.config.token).toBe(TOKEN); // the client can still read it
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(inspect(r, { depth: 5, showHidden: false })).not.toContain(TOKEN);
    expect(JSON.stringify({ ...r.config })).not.toContain(TOKEN);
    expect(Object.keys(r.config)).not.toContain("token");
  });
});

describe("validateTcmsBaseUrl (SSRF guard)", () => {
  it.each([
    ["http://te-portal.allofresh.com/tcms", "https"],
    ["ftp://te-portal.allofresh.com", "https"],
    ["https://user:pw@te-portal.allofresh.com/tcms", "credentials"],
    ["https://te-portal.allofresh.com/tcms?x=1", "query"],
    ["https://te-portal.allofresh.com/tcms#frag", "query"],
    ["https://te-portal.allofresh.com:8443/tcms", "port"],
    ["https://127.0.0.1/tcms", "IP"],
    ["https://169.254.169.254/latest", "IP"],
    ["https://10.0.0.5", "IP"],
    ["https://[::1]/tcms", "IP"],
    ["https://localhost/tcms", "public host"],
    ["https://tcms/tcms", "public host"],
    ["https://db.internal/tcms", "public host"],
    ["https://printer.local/tcms", "public host"],
    ["https://te-portal.allofresh.com/%2e%2e/admin", "unsafe path"],
    ["https://te-portal.allofresh.com/a//b", "unsafe path"],
    ["not a url", "valid URL"],
  ])("refuses %s", (raw, why) => {
    const r = validateTcmsBaseUrl(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.problem).toContain(why);
      expect(r.problem).not.toContain("allofresh"); // the reason never echoes the value
    }
  });

  it("accepts and normalises the real portal address", () => {
    expect(validateTcmsBaseUrl("https://TE-Portal.allofresh.com/tcms/")).toEqual({ ok: true, baseUrl: BASE });
    expect(validateTcmsBaseUrl("https://te-portal.allofresh.com")).toEqual({ ok: true, baseUrl: "https://te-portal.allofresh.com" });
  });
});

describe("local TCMS during development", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("accepts http(s)://localhost with a port only when NODE_ENV is development", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(validateTcmsBaseUrl("http://localhost:3001/tcms")).toEqual({ ok: true, baseUrl: "http://localhost:3001/tcms" });
    expect(validateTcmsBaseUrl("https://localhost:3001/tcms/")).toEqual({ ok: true, baseUrl: "https://localhost:3001/tcms" });
    for (const env of ["production", "test"]) {
      vi.stubEnv("NODE_ENV", env);
      expect(validateTcmsBaseUrl("http://localhost:3001/tcms").ok, env).toBe(false);
    }
  });
  it("still refuses everything else local, and unsafe parts, in development", () => {
    vi.stubEnv("NODE_ENV", "development");
    for (const raw of ["http://127.0.0.1:3001/tcms", "http://[::1]:3001", "http://tcms.local:3001", "http://localhost.evil.com:3001", "http://u:p@localhost:3001", "http://localhost:3001/tcms?x=1", "http://localhost:3001/%2e%2e/x", "http://localhost:3001/a//b", "ftp://localhost:3001"]) {
      expect(validateTcmsBaseUrl(raw).ok, raw).toBe(false);
    }
  });
});
