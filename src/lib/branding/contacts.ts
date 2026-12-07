/**
 * Support contacts shown on the login page: a name and, optionally, a link (email, Slack or Google Chat DM, any web page).
 * Pure, so the server validator, the Settings form and the login page all apply the same rules.
 *
 * Links are restricted to a few safe schemes: this text reaches an unauthenticated page, and a `javascript:` or `data:` URL
 * in an href would run script. A bare email address is turned into a mailto: link.
 */

export type SupportContact = { name: string; url: string };

export const CONTACT_LIMITS = { max: 10, name: 40, url: 300 } as const;
const SAFE_PROTOCOLS = new Set(["https:", "http:", "mailto:", "slack:", "tel:"]);
const EMAIL = /^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/;

const clean = (s: unknown) => (typeof s === "string" ? s.replace(/[\u0000-\u001f\u007f]/g, "").trim() : "");

export type UrlResult = { ok: true; url: string } | { ok: false; message: string };

/** "" stays "" (a name with no link); an email becomes mailto:; anything else must be a URL with a safe scheme. */
export function normalizeContactUrl(raw: unknown): UrlResult {
  const t = clean(raw);
  if (!t) return { ok: true, url: "" };
  if (t.length > CONTACT_LIMITS.url) return { ok: false, message: `A link must be at most ${CONTACT_LIMITS.url} characters.` };
  if (EMAIL.test(t)) return { ok: true, url: `mailto:${t}` };
  let parsed: URL;
  try {
    parsed = new URL(t);
  } catch {
    return { ok: false, message: `"${t.slice(0, 40)}" is not a valid link. Use an email address or a full link like https://…` };
  }
  if (!SAFE_PROTOCOLS.has(parsed.protocol)) return { ok: false, message: `Links may start with https://, http://, mailto:, slack:// or tel: ("${parsed.protocol}" is not allowed).` };
  return { ok: true, url: t };
}

/** The href to render, or null when the stored link is missing or not safe (checked again at render, whatever was stored). */
export function safeContactHref(url: unknown): string | null {
  const r = normalizeContactUrl(url);
  return r.ok && r.url ? r.url : null;
}

/** A list tidied for comparing and saving: trimmed, emails turned into mailto:, fully empty rows dropped. Never throws; an invalid link is kept as typed so the form can flag it. */
export function canonicalContacts(list: readonly SupportContact[]): SupportContact[] {
  return list
    .map((c) => {
      const url = clean(c.url);
      const n = normalizeContactUrl(url);
      return { name: clean(c.name), url: n.ok ? n.url : url };
    })
    .filter((c) => c.name || c.url);
}

/** One message for the first problem, or null. */
export function contactsProblem(list: readonly SupportContact[]): string | null {
  const rows = canonicalContacts(list);
  if (rows.length > CONTACT_LIMITS.max) return `At most ${CONTACT_LIMITS.max} support contacts.`;
  for (const [i, c] of rows.entries()) {
    const row = `Contact ${i + 1}`;
    if (!c.name) return `${row}: add a name.`;
    if (c.name.length > CONTACT_LIMITS.name) return `${row}: the name must be at most ${CONTACT_LIMITS.name} characters.`;
    const u = normalizeContactUrl(c.url);
    if (!u.ok) return `${row}: ${u.message}`;
  }
  return null;
}
