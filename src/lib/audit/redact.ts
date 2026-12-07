/**
 * Redaction for anything written to the audit trail or shown from it.
 *
 * Two layers, because either alone leaks: a key-name rule (a field called `client_secret` is dropped whatever it
 * holds) and a value rule (a JWT or an encrypted-settings blob pasted into an innocently named field is still
 * dropped). Output is also bounded in depth, breadth and string length so a hostile or runaway payload cannot
 * bloat the table.
 */

export const REDACTED = "[redacted]";

const SENSITIVE_KEY =
  /pass(word|phrase)?|secret|token|authori[sz]ation|cookie|session[_.-]?(id|token|secret|cookie|key|jti)|^session$|api[_-]?key|credential|bearer|private|code[_-]?verifier|nonce|jwt|hash|signature|\botp\b|\bsalt\b|\bpin\b/i;

/**
 * A boolean or number under a key like `auth.password_enabled` or `max_attempts` is a setting, not a secret, and
 * that is precisely the change an auditor needs to see. Strings never get this exception.
 */
const FLAG_KEY = /[_.-](enabled|required|configured|verified|present|set|count|minutes|attempts|mode|length|changed)$/i;

const SENSITIVE_VALUE: RegExp[] = [
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/, // JWT
  /\benc:v\d+:/, // secretBox ciphertext
  /\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:gh[pousr]_|github_pat_|xox[abprs]-|sk-)[A-Za-z0-9_-]{16,}/, // GitHub / Slack / API-key shaped
  /\bGOCSPX-[A-Za-z0-9_-]{10,}/, // Google OAuth client secret
];

const MAX_DEPTH = 6;
const MAX_KEYS = 50;
const MAX_ITEMS = 50;
const MAX_STRING = 500;

export function redactValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === "string") {
    if (SENSITIVE_VALUE.some((re) => re.test(value))) return REDACTED;
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return value.toString();
  if (depth >= MAX_DEPTH) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((v) => redactValue(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, MAX_KEYS)) {
      const harmlessFlag = (typeof v === "boolean" || typeof v === "number") && FLAG_KEY.test(k);
      out[k] = SENSITIVE_KEY.test(k) && !harmlessFlag ? REDACTED : redactValue(v, depth + 1);
    }
    return out;
  }
  return "[unsupported]";
}

/** JSON text of the redacted value, or null for nothing. Never throws. */
export function redactedJson(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  try {
    return JSON.stringify(redactValue(value));
  } catch {
    return JSON.stringify(REDACTED);
  }
}

/**
 * Only the fields that differ, so an audit row shows what a change did rather than a full copy of the
 * configuration (which keeps unchanged sensitive-adjacent fields out of the log altogether).
 */
export function changedFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      b[key] = before[key] ?? null;
      a[key] = after[key] ?? null;
    }
  }
  return { before: b, after: a };
}
