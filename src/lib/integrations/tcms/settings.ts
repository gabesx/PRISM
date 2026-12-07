import { prisma } from "@/lib/db";
import { getSetting, setSetting } from "@/lib/settings";
import { isEncryptionConfigured } from "@/lib/secretBox";
import type { TcmsSettingsView } from "@/lib/tcmsSettingsView";
import { isTcmsTokenShape, isValidTcmsTimeoutMs, readTcmsApiConfig, TCMS_API_DEFAULT_TIMEOUT_MS, TCMS_TIMEOUT_RANGE_MS, validateTcmsBaseUrl, type TcmsApiConfigResult } from "./config";

/**
 * Where the TCMS connection is kept: the settings table (Settings -> Test Case Management Integration). The token is stored encrypted
 * (SECRET_SETTING_KEYS) and is write-only: nothing here returns it to a browser, only whether one is saved and its last four characters.
 * The environment (TCMS_KEY, TCMS_API_BASE_URL, TCMS_API_TIMEOUT_MS) stays as the fallback for a field that is not saved here.
 */
export const TCMS_TOKEN_KEY = "tcms.api_token";
export const TCMS_BASE_URL_KEY = "tcms.api_base_url";
export const TCMS_TIMEOUT_KEY = "tcms.api_timeout_ms";

export type { TcmsSettingsView };

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** The environment, with each field replaced by what is saved in Settings. */
async function effectiveEnv(): Promise<Record<string, string | undefined>> {
  const [token, baseUrl, timeout] = await Promise.all([getSetting(TCMS_TOKEN_KEY), getSetting(TCMS_BASE_URL_KEY), getSetting(TCMS_TIMEOUT_KEY)]);
  const env = { ...process.env } as Record<string, string | undefined>;
  if (str(token)) env.TCMS_KEY = str(token);
  if (str(baseUrl)) env.TCMS_API_BASE_URL = str(baseUrl);
  if (typeof timeout === "number" || str(timeout)) env.TCMS_API_TIMEOUT_MS = String(timeout);
  return env;
}

/** The connection the TCMS client should use: Settings first, then the environment. */
export async function resolveTcmsApiConfig(): Promise<TcmsApiConfigResult> {
  return readTcmsApiConfig(await effectiveEnv());
}

export async function loadTcmsSettingsView(): Promise<TcmsSettingsView> {
  const [token, baseUrl, timeout] = await Promise.all([getSetting(TCMS_TOKEN_KEY), getSetting(TCMS_BASE_URL_KEY), getSetting(TCMS_TIMEOUT_KEY)]);
  const result = readTcmsApiConfig(await effectiveEnv());
  const saved = str(token);
  return {
    baseUrl: str(baseUrl),
    timeoutMs: typeof timeout === "number" && isValidTcmsTimeoutMs(timeout) ? timeout : TCMS_API_DEFAULT_TIMEOUT_MS,
    tokenSaved: saved !== "",
    tokenHint: saved ? saved.slice(-4) : "",
    encryptionConfigured: isEncryptionConfigured(),
    state: result.state,
    problems: result.state === "invalid" ? result.problems : [],
    range: { minMs: TCMS_TIMEOUT_RANGE_MS.min, maxMs: TCMS_TIMEOUT_RANGE_MS.max, defaultMs: TCMS_API_DEFAULT_TIMEOUT_MS },
  };
}

export type TcmsSettingsPatch = {
  /** A new token to save. Omit or send empty to keep the current one. */
  token?: unknown;
  /** True removes the saved token. */
  clearToken?: unknown;
  baseUrl?: unknown;
  timeoutMs?: unknown;
};

export type TcmsSaveResult = { ok: true; changed: string[] } | { ok: false; status: number; message: string; errors: Record<string, string> };

/** Validate the whole patch first (nothing is written if any field is bad), then save and audit which fields changed (never values). */
export async function saveTcmsSettings(actorId: number, patch: TcmsSettingsPatch): Promise<TcmsSaveResult> {
  const errors: Record<string, string> = {};
  const writes: Array<[string, unknown]> = [];
  const changed: string[] = [];

  if (patch.baseUrl !== undefined) {
    const raw = typeof patch.baseUrl === "string" ? patch.baseUrl.trim() : null;
    if (raw === null) errors.baseUrl = "Enter the address as text.";
    else if (raw === "") {
      writes.push([TCMS_BASE_URL_KEY, ""]);
      changed.push("baseUrl");
    } else {
      const v = validateTcmsBaseUrl(raw);
      if (v.ok) {
        writes.push([TCMS_BASE_URL_KEY, v.baseUrl]);
        changed.push("baseUrl");
      } else errors.baseUrl = `The address ${v.problem}.`;
    }
  }

  if (patch.timeoutMs !== undefined) {
    if (patch.timeoutMs === null || patch.timeoutMs === "") {
      writes.push([TCMS_TIMEOUT_KEY, ""]);
      changed.push("timeoutMs");
    } else {
      const n = typeof patch.timeoutMs === "number" ? patch.timeoutMs : typeof patch.timeoutMs === "string" && /^\d+$/.test(patch.timeoutMs.trim()) ? Number(patch.timeoutMs) : NaN;
      if (isValidTcmsTimeoutMs(n)) {
        writes.push([TCMS_TIMEOUT_KEY, n]);
        changed.push("timeoutMs");
      } else errors.timeoutMs = `Use a whole number of milliseconds from ${TCMS_TIMEOUT_RANGE_MS.min} to ${TCMS_TIMEOUT_RANGE_MS.max}.`;
    }
  }

  if (patch.clearToken === true) {
    writes.push([TCMS_TOKEN_KEY, ""]);
    changed.push("token");
  } else if (typeof patch.token === "string" && patch.token.trim() !== "") {
    const t = patch.token.trim();
    if (!isTcmsTokenShape(t)) errors.token = "This does not look like a TCMS API token (tcms_ followed by 48 hex characters).";
    else if (!isEncryptionConfigured()) return { ok: false, status: 503, message: "SETTINGS_ENCRYPTION_KEY is not configured: the token cannot be saved securely.", errors: {} };
    else if (t !== str(await getSetting(TCMS_TOKEN_KEY))) {
      writes.push([TCMS_TOKEN_KEY, t]);
      changed.push("token");
    }
  } else if (patch.token !== undefined && typeof patch.token !== "string") errors.token = "Enter the token as text.";

  if (Object.keys(errors).length > 0) return { ok: false, status: 422, message: "Nothing was saved.", errors };
  for (const [k, v] of writes) await setSetting(k, v);
  if (changed.length > 0) {
    await prisma.auditLog.create({ data: { userId: actorId, action: "settings.tcms.updated", details: JSON.stringify({ fields: changed }) } });
  }
  return { ok: true, changed };
}
