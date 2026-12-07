import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getAllSettings, invalidateSettingsSnapshot } from "@/lib/settings";
import { changedFields } from "@/lib/audit/redact";
import { recordSecurityEvent, type SecurityAction } from "@/lib/audit/security";
import { getEffectiveVersion } from "@/lib/legal/effective";
import { ENFORCED_PHASE } from "@/lib/config/authPhase";
import { DEFAULT_PRIMARY, HEX_COLOR } from "@/lib/branding/color";
import { parseIsoUtc } from "@/lib/isoTime";
import { BRANDING_LIMITS, MASCOT_ANIM, MASCOT_MAX_MB } from "@/lib/branding/limits";
import { canonicalContacts, contactsProblem, type SupportContact } from "@/lib/branding/contacts";
import { brandAssetUrl, getBrandAssetHashes } from "@/lib/branding/cache";
import { buildMascotAnim, type MascotAnim } from "@/lib/branding/mascotAnim";
export type { MascotAnim } from "@/lib/branding/mascotAnim";

/**
 * Authentication, branding, registration, session and legal configuration.
 *
 * Deliberately NOT part of SETTING_DEFAULTS: the generic /api/settings/config endpoint reads and writes only keys
 * listed there, so nothing here can be reached through it. These keys are written only through `updateAuthConfig`
 * (validated, audited in the same transaction) and read through `readAuthConfig` (server side) or
 * `getPublicLoginConfig` (the one public, field-by-field allow-listed view).
 *
 * A setting is writable only from the phase that enforces it. Storing a value nothing honours would let the UI
 * claim a protection that does not exist, so until then it has a default, a validator and no writer.
 */


type Result<T> = { ok: true; value: T } | { ok: false; message: string };
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const bad = (message: string): Result<never> => ({ ok: false, message });

const stripControl = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, "").trim();

function text(label: string, max: number, opts: { allowEmpty?: boolean } = {}) {
  return (v: unknown): Result<string> => {
    if (typeof v !== "string") return bad(`${label} must be text.`);
    const t = stripControl(v);
    if (!t && !opts.allowEmpty) return bad(`${label} is required.`);
    if (t.length > max) return bad(`${label} must be at most ${max} characters.`);
    return ok(t);
  };
}

const color = (label: string) => (v: unknown): Result<string> =>
  typeof v === "string" && HEX_COLOR.test(v) ? ok(v.toLowerCase()) : bad(`${label} must be a hex color like #047857.`);

const bool = (label: string) => (v: unknown): Result<boolean> =>
  typeof v === "boolean" ? ok(v) : bad(`${label} must be on or off.`);

const oneOf = <T extends string>(label: string, allowed: readonly T[]) => (v: unknown): Result<T> =>
  typeof v === "string" && (allowed as readonly string[]).includes(v) ? ok(v as T) : bad(`${label} must be one of: ${allowed.join(", ")}.`);

const intIn = (label: string, min: number, max: number, extra: readonly number[] = []) => (v: unknown): Result<number> =>
  typeof v === "number" && Number.isInteger(v) && ((v >= min && v <= max) || extra.includes(v))
    ? ok(v)
    : bad(`${label} must be a whole number from ${min} to ${max}${extra.length ? ` (or ${extra.join(", ")})` : ""}.`);

/** Support contacts: a list of { name, url }; the link may be empty, an email (becomes mailto:) or a safe URL (see lib/branding/contacts.ts). */
function contacts(v: unknown): Result<SupportContact[]> {
  if (!Array.isArray(v)) return bad("Support contacts must be a list.");
  const rows: SupportContact[] = [];
  for (const item of v) {
    if (!item || typeof item !== "object") return bad("Each support contact needs a name and a link.");
    const { name, url } = item as Record<string, unknown>;
    if (typeof name !== "string" || (url !== undefined && typeof url !== "string")) return bad("Each support contact needs a name and a link.");
    rows.push({ name, url: (url as string | undefined) ?? "" });
  }
  const problem = contactsProblem(rows);
  return problem ? bad(problem) : ok(canonicalContacts(rows));
}

const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
function domains(v: unknown): Result<string[]> {
  if (!Array.isArray(v)) return bad("Allowed domains must be a list.");
  if (v.length > 50) return bad("At most 50 allowed domains.");
  const out = new Set<string>();
  for (const item of v) {
    const d = typeof item === "string" ? item.trim().toLowerCase() : "";
    if (!DOMAIN.test(d)) return bad(`"${String(item).slice(0, 60)}" is not a valid domain (no wildcards, no @).`);
    out.add(d);
  }
  return ok([...out]);
}

const EMAIL = /^(?=.{3,254}$)[a-z0-9._%+-]{1,64}@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
function emails(v: unknown): Result<string[]> {
  if (!Array.isArray(v)) return bad("Allowed accounts must be a list.");
  if (v.length > 200) return bad("At most 200 allowed accounts.");
  const out = new Set<string>();
  for (const item of v) {
    const e = typeof item === "string" ? item.trim().toLowerCase() : "";
    if (!EMAIL.test(e)) return bad(`"${String(item).slice(0, 60)}" is not a valid email address (no wildcards, no names).`);
    out.add(e);
  }
  return ok([...out]);
}

type Def<T = unknown> = {
  key: string;
  /** Included in the public login config (via an explicit field below, never by filtering). */
  public: boolean;
  default: T;
  validate: (v: unknown) => Result<T>;
  /** First phase in which anything enforces this key, and so the first in which it may be written. */
  phase: number;
  /** Writing it is security-relevant: it needs the confirmation step in the UI and uses a security audit action. */
  sensitive?: boolean;
  action?: SecurityAction;
  /** Written only by the code that earns it (e.g. provider verification), never from a settings form or patch. */
  internalOnly?: boolean;
  /** Changed only through the provider endpoint (lib/oidc/googleConfig.ts), which resets the verification in the same transaction. */
  viaProviderEndpoint?: boolean;
};

const def = <const K extends string, T>(d: Omit<Def<T>, "key"> & { key: K }) => d;

export const AUTH_CONFIG_DEFS = [
  // Branding (phase 3 renders them; cosmetic, so low sensitivity)
  def({ key: "branding.app_name", public: true, default: "Performance Dashboard", validate: text("Application name", BRANDING_LIMITS.name), phase: 1, action: "branding.changed" }),
  def({ key: "branding.subtitle", public: true, default: "Sign in to continue", validate: text("Subtitle", BRANDING_LIMITS.subtitle, { allowEmpty: true }), phase: 1, action: "branding.changed" }),
  def({ key: "branding.org_name", public: true, default: "", validate: text("Organization name", BRANDING_LIMITS.orgName, { allowEmpty: true }), phase: 1, action: "branding.changed" }),
  def({ key: "branding.primary_color", public: true, default: DEFAULT_PRIMARY, validate: color("Primary color"), phase: 1, action: "branding.changed" }),
  def({ key: "branding.login_background_color", public: true, default: "#f1f5f9", validate: color("Login background color"), phase: 1, action: "branding.changed" }),
  def({ key: "branding.login_footer", public: true, default: "Allofresh · Performance Module", validate: text("Login footer", BRANDING_LIMITS.footer, { allowEmpty: true }), phase: 1, action: "branding.changed" }),
  // Login page content: every visible line of the sign-in page, so none of it is hard-coded. Empty = that element is hidden (the
  // heading, intro and tab labels fall back to their defaults when emptied, since the page is unusable without them).
  def({ key: "branding.login_hero_enabled", public: true, default: true, validate: bool("Show left panel"), phase: 1, action: "branding.changed" }),
  def({ key: "branding.login_hero_badge", public: true, default: "AlloFresh Performance Portal", validate: text("Hero badge", BRANDING_LIMITS.heroBadge, { allowEmpty: true }), phase: 1, action: "branding.changed" }),
  def({ key: "branding.login_hero_title_1", public: true, default: "Momus", validate: text("Hero headline (first line)", BRANDING_LIMITS.heroTitle, { allowEmpty: true }), phase: 1, action: "branding.changed" }),
  def({ key: "branding.login_hero_title_2", public: true, default: "Performance", validate: text("Hero headline (second line)", BRANDING_LIMITS.heroTitle, { allowEmpty: true }), phase: 1, action: "branding.changed" }),
  def({ key: "branding.login_hero_tagline", public: true, default: "Track analytics, manage team metrics, and boost operational efficiency seamlessly.", validate: text("Hero tagline", BRANDING_LIMITS.heroTagline, { allowEmpty: true }), phase: 1, action: "branding.changed" }),
  def({ key: "branding.login_mascot_label", public: true, default: "Official Mascot", validate: text("Mascot label", BRANDING_LIMITS.mascotLabel, { allowEmpty: true }), phase: 1, action: "branding.changed" }),
  def({ key: "branding.login_mascot_caption", public: true, default: "Momus AI Assistant", validate: text("Mascot caption", BRANDING_LIMITS.mascotCaption, { allowEmpty: true }), phase: 1, action: "branding.changed" }),
  def({ key: "branding.login_heading", public: true, default: "Sign in", validate: text("Sign-in heading", BRANDING_LIMITS.heading), phase: 1, action: "branding.changed" }),
  def({ key: "branding.login_intro", public: true, default: "Select your preferred method to access your dashboard", validate: text("Sign-in intro", BRANDING_LIMITS.intro, { allowEmpty: true }), phase: 1, action: "branding.changed" }),
  def({ key: "branding.login_version_badge", public: true, default: "", validate: text("Version badge", BRANDING_LIMITS.versionBadge, { allowEmpty: true }), phase: 1, action: "branding.changed" }),
  def({ key: "branding.login_tab_sso", public: true, default: "SSO Quick Access", validate: text("SSO tab label", BRANDING_LIMITS.tab), phase: 1, action: "branding.changed" }),
  def({ key: "branding.login_tab_password", public: true, default: "Email & Password", validate: text("Password tab label", BRANDING_LIMITS.tab), phase: 1, action: "branding.changed" }),
  def({ key: "branding.login_notice", public: true, default: "", validate: text("Sign-in notice", BRANDING_LIMITS.notice, { allowEmpty: true }), phase: 1, action: "branding.changed" }),
  def({ key: "branding.login_intro_single", public: true, default: "Sign in to access your dashboard", validate: text("Sign-in intro (one method)", BRANDING_LIMITS.introSingle, { allowEmpty: true }), phase: 1, action: "branding.changed" }),
  def({ key: "branding.login_support_contacts", public: true, default: [] as SupportContact[], validate: contacts, phase: 1, action: "branding.changed" }),
  def({ key: "branding.theme", public: true, default: "light" as "light" | "dark" | "system", validate: oneOf("Theme", ["light", "dark", "system"] as const), phase: 1, action: "branding.changed" }),
  // Login mascot: upload cap and sprite-sheet animation (cosmetic; the cap is read server-side only)
  def({ key: "branding.mascot_max_mb", public: false, default: MASCOT_MAX_MB.default as number, validate: intIn("Mascot size limit (MB)", MASCOT_MAX_MB.min, MASCOT_MAX_MB.max), phase: 1, action: "branding.changed" }),
  def({ key: "branding.mascot_anim_enabled", public: true, default: false, validate: bool("Animate the mascot"), phase: 1, action: "branding.changed" }),
  def({ key: "branding.mascot_anim_columns", public: true, default: 8, validate: intIn("Sprite columns", 1, MASCOT_ANIM.gridMax), phase: 1, action: "branding.changed" }),
  def({ key: "branding.mascot_anim_rows", public: true, default: 11, validate: intIn("Sprite rows", 1, MASCOT_ANIM.gridMax), phase: 1, action: "branding.changed" }),
  def({ key: "branding.mascot_anim_fps", public: true, default: MASCOT_ANIM.fps.default as number, validate: intIn("Frames per second", MASCOT_ANIM.fps.min, MASCOT_ANIM.fps.max), phase: 1, action: "branding.changed" }),
  def({ key: "branding.mascot_anim_idle_row", public: true, default: 0, validate: intIn("Idle row", 0, MASCOT_ANIM.gridMax - 1), phase: 1, action: "branding.changed" }),
  def({ key: "branding.mascot_anim_idle_frames", public: true, default: 6, validate: intIn("Idle frames", 1, MASCOT_ANIM.gridMax), phase: 1, action: "branding.changed" }),
  def({ key: "branding.mascot_anim_action_enabled", public: true, default: true, validate: bool("Play a second clip on click"), phase: 1, action: "branding.changed" }),
  def({ key: "branding.mascot_anim_action_row", public: true, default: 3, validate: intIn("Click row", 0, MASCOT_ANIM.gridMax - 1), phase: 1, action: "branding.changed" }),
  def({ key: "branding.mascot_anim_action_frames", public: true, default: 4, validate: intIn("Click frames", 1, MASCOT_ANIM.gridMax), phase: 1, action: "branding.changed" }),
  // Sign-in methods (phase 4)
  def({ key: "auth.password_enabled", public: true, default: true, validate: bool("Email & password"), phase: 4.4, sensitive: true, action: "auth.provider_disabled" }),
  def({ key: "auth.google_enabled", public: true, default: false, validate: bool("Google sign-in"), phase: 4.4, sensitive: true, action: "auth.provider_enabled" }),
  def({ key: "auth.google.client_id", public: false, default: "", validate: text("Google client ID", 200, { allowEmpty: true }), phase: 4.4, sensitive: true, action: "auth.provider_configured", viaProviderEndpoint: true }),
  // Set only by the provider verification step (phase 4), never by a form: it is the proof the provider works.
  def({ key: "auth.google.verified_at", public: false, default: null as string | null, validate: (v) => (v === null || parseIsoUtc(v) ? ok(v as string | null) : bad("Invalid.")), phase: 4.4, internalOnly: true }),
  // Verification state of the Google provider: written only by lib/oidc/googleConfig.ts, never by a form or a patch.
  def({ key: "auth.google.verified_fingerprint", public: false, default: null as string | null, validate: (v) => (v === null || (typeof v === "string" && /^[0-9a-f]{64}$/.test(v)) ? ok(v as string | null) : bad("Invalid.")), phase: 4.3, internalOnly: true }),
  def({ key: "auth.google.verified_by", public: false, default: null as number | null, validate: (v) => (v === null || (typeof v === "number" && Number.isInteger(v) && v > 0) ? ok(v as number | null) : bad("Invalid.")), phase: 4.3, internalOnly: true }),
  def({ key: "auth.google.last_test_failed_at", public: false, default: null as string | null, validate: (v) => (parseIsoUtc(v) ? ok(v as string) : v === null ? ok(null) : bad("Invalid.")), phase: 4.3, internalOnly: true }),
  def({ key: "auth.google.last_test_failure", public: false, default: null as string | null, validate: (v) => (v === null || (typeof v === "string" && /^[a-z_]{3,40}$/.test(v)) ? ok(v as string | null) : bad("Invalid.")), phase: 4.3, internalOnly: true }),
  def({ key: "auth.allowed_domains", public: false, default: [] as string[], validate: domains, phase: 4.4, sensitive: true, action: "access.domains_changed", viaProviderEndpoint: true }),
  // Individual Google accounts outside the allowed domains that may sign in / request an account anyway. Never a substitute for the domain rule at an allowed domain.
  def({ key: "auth.allowed_emails", public: false, default: [] as string[], validate: emails, phase: 4.4, sensitive: true, action: "access.domains_changed", viaProviderEndpoint: true }),
  // Least privilege only. A privileged default would turn "email domain matches" into "gets privileged access".
  def({ key: "auth.default_role", public: false, default: "user", validate: oneOf("Default role", ["user"] as const), phase: 4.4, sensitive: true, action: "access.default_role_changed" }),
  // Registration (phase 5)
  def({ key: "registration.mode", public: true, default: "disabled" as "disabled" | "invitation" | "approval", validate: oneOf("Registration", ["disabled", "invitation", "approval"] as const), phase: 5, sensitive: true, action: "registration.policy_changed" }),
  // Sessions & brute-force protection (phase 4). 0 idle = no idle limit (today's behaviour).
  def({ key: "session.idle_minutes", public: false, default: 0, validate: intIn("Idle timeout", 5, 10080, [0]), phase: 4.1, sensitive: true, action: "auth.session_policy_changed" }),
  def({ key: "session.absolute_minutes", public: false, default: 10080, validate: intIn("Absolute session lifetime", 30, 43200), phase: 4.1, sensitive: true, action: "auth.session_policy_changed" }),
  def({ key: "auth.max_attempts", public: false, default: 5, validate: intIn("Failed sign-in attempts per account", 3, 10), phase: 4.1, sensitive: true, action: "auth.config_changed" }),
  def({ key: "auth.attempt_window_minutes", public: false, default: 15, validate: intIn("Lockout window (minutes)", 5, 60), phase: 4.1, sensitive: true, action: "auth.config_changed" }),
  def({ key: "auth.max_attempts_per_ip", public: false, default: 20, validate: intIn("Failed sign-in attempts per IP", 10, 100), phase: 4.1, sensitive: true, action: "auth.config_changed" }),
  // Written once by the migration that introduced server-side sessions: the end of the transition for cookies issued before it.
  def({ key: "session.legacy_until", public: false, default: null as string | null, validate: (v) => (parseIsoUtc(v) ? ok(v as string) : v === null ? ok(null) : bad("Invalid.")), phase: 4.1, internalOnly: true }),
  // Legal (phase 6)
  def({ key: "legal.require_terms_acceptance", public: false, default: false, validate: bool("Require Terms acceptance"), phase: 6, sensitive: true, action: "legal.enforcement_changed" }),
] as const;

export type AuthConfigKey = (typeof AUTH_CONFIG_DEFS)[number]["key"];
export type AuthConfig = { [K in AuthConfigKey]: Extract<(typeof AUTH_CONFIG_DEFS)[number], { key: K }>["default"] };

const BY_KEY = new Map<string, Def>(AUTH_CONFIG_DEFS.map((d) => [d.key, d as unknown as Def]));

/** Validate one stored value against its registry entry (for readers that need a few keys without building the whole config). */
export function validateAuthConfigValue(key: AuthConfigKey, value: unknown): { ok: true; value: unknown } | { ok: false } {
  const d = BY_KEY.get(key);
  const r = d?.validate(value);
  return r?.ok ? { ok: true, value: r.value } : { ok: false };
}

export const isAuthConfigKey = (key: string): key is AuthConfigKey => BY_KEY.has(key);

/** Every value, stored or default. A stored value that no longer validates falls back to its default. */
export async function readAuthConfig(): Promise<AuthConfig> {
  const all = await getAllSettings();
  const out: Record<string, unknown> = {};
  for (const d of AUTH_CONFIG_DEFS) {
    const stored = all[d.key];
    const checked = stored === undefined ? undefined : (d as unknown as Def).validate(stored);
    out[d.key] = checked?.ok ? checked.value : d.default;
  }
  return out as AuthConfig;
}

/** Only the keys an admin has explicitly saved (and that still validate): "no saved branding" must stay distinguishable from "saved the default". */
export async function readSavedAuthConfig(): Promise<Partial<AuthConfig>> {
  const all = await getAllSettings();
  const out: Record<string, unknown> = {};
  for (const d of AUTH_CONFIG_DEFS) {
    const stored = all[d.key];
    if (stored === undefined) continue;
    const checked = (d as unknown as Def).validate(stored);
    if (checked.ok) out[d.key] = checked.value;
  }
  return out as Partial<AuthConfig>;
}

/**
 * `AUTH_FORCE_PASSWORD_LOGIN=1` is the emergency override: it makes email/password available when the stored
 * setting turned it off. It changes nothing else — the credential check, account status, role checks, rate limits
 * and session validation all still apply, and it never enables or verifies any other method.
 */
export function passwordLoginForced(): boolean {
  return process.env.AUTH_FORCE_PASSWORD_LOGIN === "1";
}

export function effectivePasswordEnabled(cfg: Pick<AuthConfig, "auth.password_enabled">): boolean {
  return cfg["auth.password_enabled"] || passwordLoginForced();
}

/** Google counts as operational only when it is switched on AND a successful verification is on record. */
export function effectiveGoogleEnabled(cfg: Pick<AuthConfig, "auth.google_enabled" | "auth.google.verified_at" | "auth.google.client_id">): boolean {
  // The flag-level view (used by tests and the settings page). What the login page shows is `isGoogleOperational`, which also
  // checks the environment kill switch and that the verification still matches the current configuration.
  return cfg["auth.google_enabled"] && Boolean(cfg["auth.google.verified_at"]) && Boolean(cfg["auth.google.client_id"]);
}

export type LoginContent = {
  /** Show the left panel (badge, headline, tagline, mascot) beside the sign-in card. */
  heroEnabled: boolean;
  heroBadge: string;
  heroTitle1: string;
  heroTitle2: string;
  heroTagline: string;
  mascotLabel: string;
  mascotCaption: string;
  heading: string;
  intro: string;
  versionBadge: string;
  tabSso: string;
  tabPassword: string;
  notice: string;
  introSingle: string;
  supportContacts: SupportContact[];
};

export type PublicLoginConfig = {
  app: { name: string; subtitle: string; orgName: string; footer: string };
  theme: { mode: "light" | "dark" | "system"; primaryColor: string; backgroundColor: string };
  assets: { logoLight: string | null; logoDark: string | null; favicon: string | null; loginBackground: string | null; loginMascot: string | null };
  /** The sign-in page's wording. Empty strings hide their element. */
  content: LoginContent;
  methods: { password: boolean; google: boolean };
  registration: { mode: "disabled" | "invitation" | "approval" };
  legal: { termsVersion: number | null; privacyVersion: number | null };
  /** Null unless the mascot exists, animation is on and the clips fit the grid. */
  mascotAnim?: MascotAnim | null;
};

/** The animation settings if they describe a playable sheet, else null (the mascot then shows as a plain picture). */
export function resolveMascotAnim(cfg: AuthConfig, image: { width: number; height: number } | null): MascotAnim | null {
  return buildMascotAnim(
    {
      enabled: cfg["branding.mascot_anim_enabled"],
      columns: cfg["branding.mascot_anim_columns"],
      rows: cfg["branding.mascot_anim_rows"],
      fps: cfg["branding.mascot_anim_fps"],
      idleRow: cfg["branding.mascot_anim_idle_row"],
      idleFrames: cfg["branding.mascot_anim_idle_frames"],
      actionEnabled: cfg["branding.mascot_anim_action_enabled"],
      actionRow: cfg["branding.mascot_anim_action_row"],
      actionFrames: cfg["branding.mascot_anim_action_frames"],
    },
    image
  );
}

const ASSET_FIELD = { logo_light: "logoLight", logo_dark: "logoDark", favicon: "favicon", login_background: "loginBackground", login_mascot: "loginMascot" } as const;

/**
 * What the unauthenticated login page may know. Built field by field — a new setting is private until someone adds
 * it here — and never reads asset bytes, secrets, the client ID, domains, roles or session policy.
 */
export async function getPublicLoginConfig(now: Date = new Date()): Promise<PublicLoginConfig> {
  const [cfg, assets, terms, privacy] = await Promise.all([
    readAuthConfig(),
    getBrandAssetHashes(),
    getEffectiveVersion("terms", now),
    getEffectiveVersion("privacy", now),
  ]);
  const urls: PublicLoginConfig["assets"] = { logoLight: null, logoDark: null, favicon: null, loginBackground: null, loginMascot: null };
  for (const [kind, sha256] of assets) {
    const field = ASSET_FIELD[kind as keyof typeof ASSET_FIELD];
    // the content hash in the URL is the cache key: replacing an asset changes the URL, so it can be cached for a year
    if (field) urls[field] = brandAssetUrl(kind, sha256);
  }
  return {
    app: {
      name: cfg["branding.app_name"],
      subtitle: cfg["branding.subtitle"],
      orgName: cfg["branding.org_name"],
      footer: cfg["branding.login_footer"],
    },
    theme: {
      mode: cfg["branding.theme"],
      primaryColor: cfg["branding.primary_color"],
      backgroundColor: cfg["branding.login_background_color"],
    },
    assets: urls,
    content: {
      heroEnabled: cfg["branding.login_hero_enabled"],
      heroBadge: cfg["branding.login_hero_badge"],
      heroTitle1: cfg["branding.login_hero_title_1"],
      heroTitle2: cfg["branding.login_hero_title_2"],
      heroTagline: cfg["branding.login_hero_tagline"],
      mascotLabel: cfg["branding.login_mascot_label"],
      mascotCaption: cfg["branding.login_mascot_caption"],
      heading: cfg["branding.login_heading"],
      intro: cfg["branding.login_intro"],
      versionBadge: cfg["branding.login_version_badge"],
      tabSso: cfg["branding.login_tab_sso"],
      tabPassword: cfg["branding.login_tab_password"],
      notice: cfg["branding.login_notice"],
      introSingle: cfg["branding.login_intro_single"],
      supportContacts: cfg["branding.login_support_contacts"],
    },
    methods: { password: effectivePasswordEnabled(cfg), google: await (await import("@/lib/oidc/googleConfig")).isGoogleOperational() },
    registration: { mode: cfg["registration.mode"] },
    legal: { termsVersion: terms?.version ?? null, privacyVersion: privacy?.version ?? null },
    mascotAnim: await mascotAnimFor(cfg, urls.loginMascot),
  };
}

async function mascotAnimFor(cfg: AuthConfig, mascotUrl: string | null): Promise<MascotAnim | null> {
  if (!mascotUrl || !cfg["branding.mascot_anim_enabled"]) return null; // no extra query unless animation is on
  const row = await prisma.brandAsset.findUnique({ where: { kind: "login_mascot" }, select: { width: true, height: true } });
  return resolveMascotAnim(cfg, row);
}

export type ConfigUpdateResult =
  | { ok: true; changed: string[] }
  | { ok: false; status: 422 | 403; errors: Record<string, string> };

/** Google cannot be switched on yet; `blockers` says why, in plain words. */
export class EnableBlockedError extends Error {
  constructor(readonly blockers: string[]) {
    super("Google sign-in cannot be enabled yet.");
    this.name = "EnableBlockedError";
  }
}

export type ConfigPlan = { changes: [string, unknown][]; current: AuthConfig };

/**
 * Validate a patch against the registry and work out what would change, writing nothing. Unknown keys, internal-only
 * keys and keys not yet enforced are rejected, not ignored — a silent ignore would let a client believe a protection
 * was switched on. `sensitive` changes must be confirmed by the caller (`confirmed: true`); the UI asks, the server
 * insists.
 */
export async function planAuthConfigChange(
  patch: Record<string, unknown>,
  confirmed = false
): Promise<{ ok: true; plan: ConfigPlan } | { ok: false; status: 422 | 403; errors: Record<string, string> }> {
  const errors: Record<string, string> = {};
  const next = new Map<string, unknown>();
  for (const [key, raw] of Object.entries(patch)) {
    const d = BY_KEY.get(key);
    if (!d) {
      errors[key] = "Unknown setting.";
      continue;
    }
    if (d.internalOnly) {
      errors[key] = "This value is set by the system, not by configuration.";
      continue;
    }
    if (d.viaProviderEndpoint) {
      errors[key] = "Change this through the Google provider settings, which also reset its verification.";
      continue;
    }
    if (d.phase > ENFORCED_PHASE) {
      errors[key] = "This setting cannot be changed yet.";
      continue;
    }
    const checked = d.validate(raw);
    if (!checked.ok) errors[key] = checked.message;
    else next.set(key, checked.value);
  }
  if (Object.keys(errors).length > 0) return { ok: false, status: 422, errors };

  const current = await readAuthConfig();
  // At least one sign-in method must stay on, whoever is signing in: refuse a change that would leave none. Only checked when the patch
  // touches a method, so an unrelated save still works. (AUTH_FORCE_PASSWORD_LOGIN counts as password being on: it is the emergency way in.)
  if (next.has("auth.password_enabled") || next.has("auth.google_enabled")) {
    const merged = { ...current, ...Object.fromEntries(next) } as AuthConfig;
    if (!effectivePasswordEnabled(merged) && !merged["auth.google_enabled"]) {
      const key = next.get("auth.password_enabled") === false ? "auth.password_enabled" : "auth.google_enabled";
      return { ok: false, status: 422, errors: { [key]: "At least one sign-in method must stay on. Turn another one on first. Nothing was changed." } };
    }
  }
  // Approval mode only means something when people can actually arrive: Google must be on and an allowed domain must be listed. Refused
  // otherwise, so the setting can never claim a protection (or an open door) that nothing delivers.
  if (next.get("registration.mode") === "approval") {
    const merged = { ...current, ...Object.fromEntries(next) } as AuthConfig;
    if (!effectiveGoogleEnabled(merged)) return { ok: false, status: 422, errors: { "registration.mode": "Approval needs Google sign-in to be switched on and verified first. Nothing was changed." } };
    if (merged["auth.allowed_domains"].length === 0 && merged["auth.allowed_emails"].length === 0) return { ok: false, status: 422, errors: { "registration.mode": "Add at least one allowed Google Workspace domain (or allowed account) before turning on approval. Nothing was changed." } };
  }
  const changes = [...next].filter(([k, v]) => JSON.stringify(current[k as AuthConfigKey]) !== JSON.stringify(v));
  if (changes.some(([k]) => BY_KEY.get(k)?.sensitive) && !confirmed) {
    return { ok: false, status: 403, errors: { _: "This change needs to be confirmed." } };
  }
  return { ok: true, plan: { changes, current } };
}

/** Persist a plan and its audit rows inside the caller's transaction. Call `invalidateSettingsSnapshot()` after commit. */
export async function writeAuthConfigChanges(tx: Prisma.TransactionClient, actorId: number, plan: ConfigPlan): Promise<void> {
  const { changes, current } = plan;
  // Switching a sign-in method off must never leave the installation without a way in: checked here, in the changing
  // transaction and under the admin-access lock (lib/adminAccess.ts), so it cannot be raced. Later steps add Google's
  // settings to this same check. Imported lazily because adminAccess itself reads this module.
  const passwordToggle = changes.find(([key]) => key === "auth.password_enabled");
  const googleToggle = changes.find(([key]) => key === "auth.google_enabled");
  if (passwordToggle || googleToggle) {
    const { assertAdminAccessPath } = await import("@/lib/adminAccess");
    // Turning Google ON needs a verified provider and a verifying administrator who can really use it (nothing is written otherwise).
    if (googleToggle?.[1] === true) {
      const { googleEnableBlockers } = await import("@/lib/oidc/googleConfig");
      const blockers = await googleEnableBlockers();
      if (blockers.length > 0) throw new EnableBlockedError(blockers);
    }
    // Turning a method OFF must leave an administrator a way in.
    await assertAdminAccessPath(tx, [], {
      ...(passwordToggle ? { passwordEnabled: passwordToggle[1] as boolean } : {}),
      ...(googleToggle ? { googleEnabled: googleToggle[1] as boolean } : {}),
    });
  }
  for (const [key, value] of changes) {
    const encoded = JSON.stringify(value);
    await tx.setting.upsert({ where: { key }, update: { value: encoded }, create: { key, value: encoded } });
  }
  // one audit row per action kind, so "branding changed" and "session policy changed" stay separately searchable
  const byAction = new Map<SecurityAction, string[]>();
  const after0 = new Map(changes);
  for (const [key] of changes) {
    // a sign-in method switched ON and OFF are different events, whichever way the registry's default action points
    const action: SecurityAction = key === "auth.password_enabled" || key === "auth.google_enabled" ? (after0.get(key) === true ? "auth.provider_enabled" : "auth.provider_disabled") : (BY_KEY.get(key)?.action ?? "auth.config_changed");
    byAction.set(action, [...(byAction.get(action) ?? []), key]);
  }
  const after = new Map(changes);
  for (const [action, keys] of byAction) {
    const before = Object.fromEntries(keys.map((k) => [k, current[k as AuthConfigKey]]));
    const afterObj = Object.fromEntries(keys.map((k) => [k, after.get(k)]));
    const diff = changedFields(before, afterObj);
    await recordSecurityEvent(
      { actorId, action, resourceType: "auth_config", resourceId: keys.join(",").slice(0, 64), before: diff.before, after: diff.after },
      tx
    );
  }
}

/** Validate a patch and persist it with its audit rows in one transaction: the change and its record both exist or neither does. */
export async function updateAuthConfig(input: {
  actorId: number;
  patch: Record<string, unknown>;
  confirmed?: boolean;
}): Promise<ConfigUpdateResult> {
  const planned = await planAuthConfigChange(input.patch, input.confirmed);
  if (!planned.ok) return planned;
  if (planned.plan.changes.length === 0) return { ok: true, changed: [] };
  try {
    await prisma.$transaction((tx: Prisma.TransactionClient) => writeAuthConfigChanges(tx, input.actorId, planned.plan));
  } catch (error) {
    if (error instanceof EnableBlockedError) {
      return { ok: false, status: 422, errors: { "auth.google_enabled": error.blockers.join(" ") } };
    }
    const { AdminLockoutError } = await import("@/lib/adminAccess");
    if (error instanceof AdminLockoutError) {
      const key = input.patch["auth.google_enabled"] !== undefined ? "auth.google_enabled" : "auth.password_enabled";
      return { ok: false, status: 422, errors: { [key]: "That would leave no administrator able to sign in. Nothing was changed." } };
    }
    throw error;
  }
  invalidateSettingsSnapshot();
  return { ok: true, changed: planned.plan.changes.map(([k]) => k) };
}
