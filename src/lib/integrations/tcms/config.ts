/**
 * Configuration for the read-only TCMS API client (te-tcms, https://te-portal.allofresh.com/tcms).
 *
 * Pure: reads an env object, never the network. Optional by design: with neither value set the integration is `disabled` and
 * Performance behaves exactly as before. A half-filled pair is `invalid`; the problem list names variables only, never values.
 *
 *   TCMS_KEY            the TCMS personal API token (`tcms_` + 48 hex). The name already used in the operator's env file.
 *   TCMS_API_BASE_URL   where that TCMS is served, e.g. https://te-portal.allofresh.com/tcms (origin plus the portal's path prefix).
 *   TCMS_API_TIMEOUT_MS optional, 1,000 to 60,000, default 15,000.
 *
 * The base URL is operator configuration, never request input, and it is validated hard because every request is sent to it with
 * the token attached: https only, no credentials, query or fragment, no IP literal, no single-label or local-looking host, and no
 * path tricks. A request can only ever reach that one origin (see client.ts).
 */

export type TcmsApiConfig = {
  /** Normalised: `https://host[/prefix]`, no trailing slash. */
  readonly baseUrl: string;
  /** Never enumerable: JSON.stringify, spreads and console.log of a config do not show it. */
  readonly token: string;
  readonly timeoutMs: number;
};

export type TcmsApiConfigResult =
  | { state: "disabled" }
  | { state: "invalid"; problems: string[] }
  | { state: "ready"; config: TcmsApiConfig };

export const TCMS_API_DEFAULT_TIMEOUT_MS = 15_000;
const TIMEOUT_MIN_MS = 1_000;
const TIMEOUT_MAX_MS = 60_000;

/** `tcms_` + 24 random bytes in hex, as te-tcms generates it (src/app/profile/tokens/actions.ts). */
const TOKEN_SHAPE = /^tcms_[0-9a-f]{48}$/;
export const isTcmsTokenShape = (v: string): boolean => TOKEN_SHAPE.test(v);
/** Whole milliseconds inside the allowed range. */
export const isValidTcmsTimeoutMs = (n: number): boolean => Number.isInteger(n) && n >= TIMEOUT_MIN_MS && n <= TIMEOUT_MAX_MS;
export const TCMS_TIMEOUT_RANGE_MS = { min: TIMEOUT_MIN_MS, max: TIMEOUT_MAX_MS } as const;

type Env = Record<string, string | undefined>;

/** The normalised base URL, or a reason it was refused. The reason never includes the value. */
export function validateTcmsBaseUrl(raw: string): { ok: true; baseUrl: string } | { ok: false; problem: string } {
  const bad = (problem: string) => ({ ok: false as const, problem });
  // The URL parser silently resolves dot segments and percent-encoded ones ("/%2e%2e/admin" becomes "/admin"), which would quietly
  // point the client somewhere the operator did not write. So the raw text is checked, not only the parsed result.
  const text = raw.trim();
  const afterScheme = text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  if (/%|\\|\/\.{1,2}(\/|$)|\/\//.test(afterScheme)) return bad("has an unsafe path");
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return bad("is not a valid URL");
  }
  // Development only (`next dev`, NODE_ENV "development"; not test, not production): a TCMS running on this machine, http or https, any port. Only the
  // host name "localhost" qualifies, never an IP literal or another local-looking name. Everything else below still applies in every environment.
  if (process.env.NODE_ENV === "development" && url.hostname.toLowerCase() === "localhost" && (url.protocol === "http:" || url.protocol === "https:")) {
    if (url.username || url.password) return bad("must not contain credentials");
    if (url.search || url.hash) return bad("must not contain a query or fragment");
    if (url.pathname.includes("%") || url.pathname.includes("\\") || url.pathname.includes("..") || url.pathname.includes("//")) return bad("has an unsafe path");
    return { ok: true, baseUrl: `${url.protocol}//${url.host}${url.pathname === "/" ? "" : url.pathname.replace(/\/$/, "")}` };
  }
  if (url.protocol !== "https:") return bad("must use https");
  if (url.username || url.password) return bad("must not contain credentials");
  if (url.search || url.hash) return bad("must not contain a query or fragment");
  if (url.port && url.port !== "443") return bad("must use the default https port");
  const host = url.hostname.toLowerCase();
  if (!host || host.startsWith("[") || /^[\d.]+$/.test(host)) return bad("must be a host name, not an IP address");
  if (!host.includes(".") || /(^|\.)(localhost|local|internal|lan|home|corp)$/.test(host)) return bad("must be a public host name");
  const path = url.pathname;
  if (path.includes("%") || path.includes("\\") || path.includes("..") || path.includes("//")) return bad("has an unsafe path");
  return { ok: true, baseUrl: `https://${host}${path === "/" ? "" : path.replace(/\/$/, "")}` };
}

export function readTcmsApiConfig(env: Env = process.env): TcmsApiConfigResult {
  const token = env.TCMS_KEY?.trim() ?? "";
  const baseRaw = env.TCMS_API_BASE_URL?.trim() ?? "";
  if (!token && !baseRaw) return { state: "disabled" };

  const problems: string[] = [];
  if (!token) problems.push("TCMS_KEY is required when TCMS_API_BASE_URL is set");
  else if (!TOKEN_SHAPE.test(token)) problems.push("TCMS_KEY does not look like a TCMS API token");

  let baseUrl = "";
  if (!baseRaw) problems.push("TCMS_API_BASE_URL is required when TCMS_KEY is set");
  else {
    const v = validateTcmsBaseUrl(baseRaw);
    if (v.ok) baseUrl = v.baseUrl;
    else problems.push(`TCMS_API_BASE_URL ${v.problem}`);
  }

  let timeoutMs: number = TCMS_API_DEFAULT_TIMEOUT_MS;
  const t = env.TCMS_API_TIMEOUT_MS?.trim();
  if (t) {
    if (!/^\d+$/.test(t) || Number(t) < TIMEOUT_MIN_MS || Number(t) > TIMEOUT_MAX_MS) {
      problems.push(`TCMS_API_TIMEOUT_MS must be a whole number from ${TIMEOUT_MIN_MS} to ${TIMEOUT_MAX_MS}`);
    } else timeoutMs = Number(t);
  }

  if (problems.length > 0) return { state: "invalid", problems };

  const config = { baseUrl, timeoutMs } as { baseUrl: string; timeoutMs: number; token: string };
  Object.defineProperty(config, "token", { value: token, enumerable: false });
  return { state: "ready", config };
}
