import { BRAND_ASSET_KINDS, BRAND_ASSET_RULES, type BrandAssetKind } from "@/lib/branding/assetRules";
import { MASCOT_MAX_MB, mascotMaxBytes } from "@/lib/branding/limits";
import { buildMascotAnim, mascotAnimErrors } from "@/lib/branding/mascotAnim";
import { BRANDING_LIMITS } from "@/lib/branding/limits";
import { DEFAULT_PRIMARY, HEX_COLOR, hexProblem } from "@/lib/branding/color";
import type { PublicLoginConfig } from "@/lib/config/authConfig";
import { canonicalContacts, contactsProblem, type SupportContact } from "@/lib/branding/contacts";

/** The branding page's editable state and the rules around it. Pure, so it is unit-tested without a browser. */

export type BrandingDraft = {
  name: string;
  subtitle: string;
  orgName: string;
  primaryColor: string;
  backgroundColor: string;
  footer: string;
  theme: "light" | "dark" | "system";
  // Login page content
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
  introSingle: string;
  notice: string;
  supportContacts: SupportContact[];
  // Login mascot: upload cap (whole MB) and sprite-sheet animation
  mascotMaxMb: number;
  mascotAnimated: boolean;
  mascotColumns: number;
  mascotRows: number;
  mascotFps: number;
  mascotIdleRow: number;
  mascotIdleFrames: number;
  mascotActionEnabled: boolean;
  mascotActionRow: number;
  mascotActionFrames: number;
};

/** The draft fields that hold plain text (everything but the contacts list). */
type TextField = { [K in keyof BrandingDraft]: BrandingDraft[K] extends string ? K : never }[keyof BrandingDraft];

export const DRAFT_KEYS: Record<keyof BrandingDraft, string> = {
  name: "branding.app_name",
  subtitle: "branding.subtitle",
  orgName: "branding.org_name",
  primaryColor: "branding.primary_color",
  backgroundColor: "branding.login_background_color",
  footer: "branding.login_footer",
  theme: "branding.theme",
  heroEnabled: "branding.login_hero_enabled",
  heroBadge: "branding.login_hero_badge",
  heroTitle1: "branding.login_hero_title_1",
  heroTitle2: "branding.login_hero_title_2",
  heroTagline: "branding.login_hero_tagline",
  mascotLabel: "branding.login_mascot_label",
  mascotCaption: "branding.login_mascot_caption",
  heading: "branding.login_heading",
  intro: "branding.login_intro",
  versionBadge: "branding.login_version_badge",
  tabSso: "branding.login_tab_sso",
  tabPassword: "branding.login_tab_password",
  introSingle: "branding.login_intro_single",
  notice: "branding.login_notice",
  supportContacts: "branding.login_support_contacts",
  mascotMaxMb: "branding.mascot_max_mb",
  mascotAnimated: "branding.mascot_anim_enabled",
  mascotColumns: "branding.mascot_anim_columns",
  mascotRows: "branding.mascot_anim_rows",
  mascotFps: "branding.mascot_anim_fps",
  mascotIdleRow: "branding.mascot_anim_idle_row",
  mascotIdleFrames: "branding.mascot_anim_idle_frames",
  mascotActionEnabled: "branding.mascot_anim_action_enabled",
  mascotActionRow: "branding.mascot_anim_action_row",
  mascotActionFrames: "branding.mascot_anim_action_frames",
};

/** The text fields with a length limit, their label, and whether they may be empty. Colours and theme are validated separately. */
const TEXT_RULES: { field: TextField; label: string; max: number; required?: boolean }[] = [
  { field: "heroBadge", label: "Hero badge", max: BRANDING_LIMITS.heroBadge },
  { field: "heroTitle1", label: "Hero headline (first line)", max: BRANDING_LIMITS.heroTitle },
  { field: "heroTitle2", label: "Hero headline (second line)", max: BRANDING_LIMITS.heroTitle },
  { field: "heroTagline", label: "Hero tagline", max: BRANDING_LIMITS.heroTagline },
  { field: "mascotLabel", label: "Mascot label", max: BRANDING_LIMITS.mascotLabel },
  { field: "mascotCaption", label: "Mascot caption", max: BRANDING_LIMITS.mascotCaption },
  { field: "heading", label: "Sign-in heading", max: BRANDING_LIMITS.heading, required: true },
  { field: "intro", label: "Sign-in intro", max: BRANDING_LIMITS.intro },
  { field: "introSingle", label: "Sign-in intro (one method)", max: BRANDING_LIMITS.introSingle },
  { field: "versionBadge", label: "Version badge", max: BRANDING_LIMITS.versionBadge },
  { field: "tabSso", label: "SSO tab label", max: BRANDING_LIMITS.tab, required: true },
  { field: "tabPassword", label: "Password tab label", max: BRANDING_LIMITS.tab, required: true },
  { field: "notice", label: "Sign-in notice", max: BRANDING_LIMITS.notice },
];

/** Trim every text field the way the server will, so "saved" and "draft" compare equal after a save. */
export function normalizeDraft(d: BrandingDraft): BrandingDraft {
  return {
    ...Object.fromEntries(
      (Object.keys(DRAFT_KEYS) as (keyof BrandingDraft)[]).map((k) => {
        const v = d[k];
        if (k === "supportContacts") return [k, canonicalContacts(v as SupportContact[])];
        if (typeof v === "boolean" || typeof v === "number" || k === "theme") return [k, v];
        return [k, k === "primaryColor" || k === "backgroundColor" ? (v as string).toLowerCase() : clean(v as string)];
      })
    ),
  } as BrandingDraft;
}

/** PublicLoginConfig.content property -> draft field. */
const CONTENT_FIELDS: [string, keyof BrandingDraft][] = [
  ["heroBadge", "heroBadge"], ["heroTitle1", "heroTitle1"], ["heroTitle2", "heroTitle2"], ["heroTagline", "heroTagline"],
  ["mascotLabel", "mascotLabel"], ["mascotCaption", "mascotCaption"], ["heading", "heading"], ["intro", "intro"],
  ["introSingle", "introSingle"], ["versionBadge", "versionBadge"], ["tabSso", "tabSso"], ["tabPassword", "tabPassword"], ["notice", "notice"],
];

export type DraftErrors = Partial<Record<keyof BrandingDraft | BrandAssetKind, string>>;

const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, "").trim();

export function validateDraft(d: BrandingDraft): DraftErrors {
  const e: DraftErrors = {};
  if (!clean(d.name)) e.name = "Application name is required.";
  else if (clean(d.name).length > BRANDING_LIMITS.name) e.name = `Application name must be at most ${BRANDING_LIMITS.name} characters.`;
  if (clean(d.subtitle).length > BRANDING_LIMITS.subtitle) e.subtitle = `Subtitle must be at most ${BRANDING_LIMITS.subtitle} characters.`;
  if (clean(d.orgName).length > BRANDING_LIMITS.orgName) e.orgName = `Organization name must be at most ${BRANDING_LIMITS.orgName} characters.`;
  if (clean(d.footer).length > BRANDING_LIMITS.footer) e.footer = `Footer must be at most ${BRANDING_LIMITS.footer} characters.`;
  for (const r of TEXT_RULES) {
    const v = clean(d[r.field]);
    if (r.required && !v) e[r.field] = `${r.label} is required.`;
    else if (v.length > r.max) e[r.field] = `${r.label} must be at most ${r.max} characters.`;
  }
  const contactProblem = contactsProblem(d.supportContacts);
  if (contactProblem) e.supportContacts = contactProblem;
  if (!(Number.isInteger(d.mascotMaxMb) && d.mascotMaxMb >= MASCOT_MAX_MB.min && d.mascotMaxMb <= MASCOT_MAX_MB.max)) e.mascotMaxMb = `The mascot size limit must be a whole number of MB from ${MASCOT_MAX_MB.min} to ${MASCOT_MAX_MB.max}.`;
  const anim = mascotAnimErrors(animSettings(d));
  if (anim.columns) e.mascotColumns = anim.columns;
  if (anim.rows) e.mascotRows = anim.rows;
  if (anim.fps) e.mascotFps = anim.fps;
  if (anim.idleRow) e.mascotIdleRow = anim.idleRow;
  if (anim.idleFrames) e.mascotIdleFrames = anim.idleFrames;
  if (anim.actionRow) e.mascotActionRow = anim.actionRow;
  if (anim.actionFrames) e.mascotActionFrames = anim.actionFrames;
  const primary = hexProblem(d.primaryColor);
  if (primary) e.primaryColor = primary; // any colour is fine: the label on it adapts (see readableOn)
  if (!HEX_COLOR.test(d.backgroundColor)) e.backgroundColor = "Use a hex colour like #f1f5f9.";
  return e;
}

export const animSettings = (d: BrandingDraft) => ({
  enabled: d.mascotAnimated, columns: d.mascotColumns, rows: d.mascotRows, fps: d.mascotFps,
  idleRow: d.mascotIdleRow, idleFrames: d.mascotIdleFrames, actionEnabled: d.mascotActionEnabled, actionRow: d.mascotActionRow, actionFrames: d.mascotActionFrames,
});

/** Quick, early feedback only: the server checks the file's real signature and dimensions. */
export function fileProblem(kind: BrandAssetKind, file: { name: string; size: number; type: string }, mascotMb: number = MASCOT_MAX_MB.default): string | null {
  const rule = { ...BRAND_ASSET_RULES[kind], ...(kind === "login_mascot" ? { maxBytes: mascotMaxBytes(mascotMb) } : {}) };
  const allowed = rule.mimes.map((m) => (m === "image/x-icon" ? "ICO" : m.replace("image/", "").toUpperCase())).join(", ");
  const type = file.type === "image/vnd.microsoft.icon" ? "image/x-icon" : file.type;
  if (!(rule.mimes as readonly string[]).includes(type)) return `${rule.label}: use ${allowed}. SVG and other formats are not accepted.`;
  if (file.size === 0) return `${rule.label}: the file is empty.`;
  if (file.size > rule.maxBytes) return `${rule.label}: the file is ${(file.size / 1024).toFixed(0)} KB; the limit is ${rule.maxBytes / 1024} KB.`;
  return null;
}

export type Staged = Partial<Record<BrandAssetKind, { file: File; previewUrl: string; width?: number; height?: number }>>;

export function changedFields(draft: BrandingDraft, saved: BrandingDraft): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(DRAFT_KEYS) as (keyof BrandingDraft)[]) {
    if (k === "supportContacts") {
      const now = canonicalContacts(draft.supportContacts);
      if (JSON.stringify(now) !== JSON.stringify(canonicalContacts(saved.supportContacts))) out[DRAFT_KEYS[k]] = now;
      continue;
    }
    if (typeof draft[k] === "boolean" || typeof draft[k] === "number") {
      if (draft[k] !== saved[k]) out[DRAFT_KEYS[k]] = draft[k];
      continue;
    }
    const norm = (v: string) => (k === "primaryColor" || k === "backgroundColor" ? v.toLowerCase() : clean(v));
    const a = norm(draft[k] as string);
    if (a !== norm(saved[k] as string)) out[DRAFT_KEYS[k]] = a;
  }
  return out;
}

export function isDirty(draft: BrandingDraft, saved: BrandingDraft, staged: Staged, removed: ReadonlySet<BrandAssetKind>): boolean {
  return Object.keys(changedFields(draft, saved)).length > 0 || BRAND_ASSET_KINDS.some((k) => staged[k] || removed.has(k));
}

/** The login config the preview renders: the draft over the published images, with staged files shown from memory. */
export function previewConfig(draft: BrandingDraft, published: Partial<Record<BrandAssetKind, string>>, staged: Staged, removed: ReadonlySet<BrandAssetKind>, mascotSize: { width: number; height: number } | null = null): PublicLoginConfig {
  const asset = (k: BrandAssetKind) => (removed.has(k) ? null : staged[k]?.previewUrl ?? published[k] ?? null);
  const valid = (c: string, fallback: string) => (HEX_COLOR.test(c) ? c : fallback);
  return {
    app: { name: clean(draft.name) || " ", subtitle: clean(draft.subtitle), orgName: clean(draft.orgName), footer: clean(draft.footer) },
    theme: { mode: draft.theme, primaryColor: valid(draft.primaryColor, DEFAULT_PRIMARY), backgroundColor: valid(draft.backgroundColor, "#f1f5f9") },
    assets: { logoLight: asset("logo_light"), logoDark: asset("logo_dark"), favicon: asset("favicon"), loginBackground: asset("login_background"), loginMascot: asset("login_mascot") },
    content: { ...(Object.fromEntries(CONTENT_FIELDS.map(([prop, field]) => [prop, clean(draft[field] as string)])) as unknown as PublicLoginConfig["content"]), supportContacts: canonicalContacts(draft.supportContacts).filter((c) => c.name), heroEnabled: draft.heroEnabled },
    methods: { password: true, google: false },
    registration: { mode: "disabled" },
    legal: { termsVersion: null, privacyVersion: null },
    mascotAnim: buildMascotAnim(animSettings(draft), asset("login_mascot") ? mascotSize : null),
  };
}
