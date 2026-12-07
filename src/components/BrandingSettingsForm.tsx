"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import LoginForm from "@/components/login/LoginForm";
import { BRAND_ASSET_KINDS, BRAND_ASSET_RULES, type BrandAssetKind } from "@/lib/branding/assetRules";
import { BRANDING_LIMITS, MASCOT_ANIM, MASCOT_MAX_MB } from "@/lib/branding/limits";
import { CONTACT_LIMITS, type SupportContact } from "@/lib/branding/contacts";
import {
  DRAFT_KEYS,
  changedFields,
  fileProblem,
  isDirty,
  normalizeDraft,
  previewConfig,
  validateDraft,
  type BrandingDraft,
  type DraftErrors,
  type Staged,
} from "@/lib/branding/form";
import { DEFAULT_PRIMARY, describeBrandText, HEX_COLOR } from "@/lib/branding/color";
import { useUnsavedChanges } from "@/lib/useUnsavedChanges";

export type BrandingInitial = {
  values: BrandingDraft;
  defaults: BrandingDraft;
  assets: { kind: BrandAssetKind; url: string; mime: string; width: number; height: number; bytes: number }[];
};

/** Draft fields that are plain text inputs. */
type TextKey = { [K in keyof BrandingDraft]: BrandingDraft[K] extends string ? K : never }[keyof BrandingDraft];

const INPUT =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 aria-[invalid=true]:border-red-400 aria-[invalid=true]:focus:ring-red-400";
const BTN_GHOST = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600";
const CARD = "bg-white rounded-xl shadow-sm px-6 py-5";

const ASSET_COPY: Record<BrandAssetKind, { title: string; hint: string }> = {
  logo_light: { title: "Logo (light)", hint: "Shown on the login page and in the header. PNG, JPEG or WebP, up to 512 KB, 16–2048 px." },
  logo_dark: { title: "Logo (dark)", hint: "Optional. Used instead of the light logo on the dark login theme. Same limits." },
  favicon: { title: "Favicon", hint: "Browser tab icon. Square PNG or ICO, up to 128 KB, 16–512 px." },
  login_background: { title: "Login background image", hint: "Optional, covers the page colour behind the login card. PNG, JPEG or WebP, up to 1 MB, 320–4096 px." },
  login_mascot: { title: "Login mascot", hint: "Optional picture in the left panel of the login page. Use a clean image (no screenshot frame). PNG, JPEG or WebP, 64–4096 px; the size limit is set under Login mascot below. For an animation, upload a sprite sheet (a grid of frames) and turn on animation below." },
};

function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-slate-700 mb-1">
        {label}
      </label>
      {children}
      {hint && !error && (
        <p id={`${id}-hint`} className="mt-1 text-xs text-slate-500">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="mt-1 text-xs text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}

const describe = (id: string, hint?: string, error?: string) => (error ? `${id}-error` : hint ? `${id}-hint` : undefined);

export default function BrandingSettingsForm({ initial }: { initial: BrandingInitial }) {
  const router = useRouter();
  const [saved, setSaved] = useState(initial.values);
  const [published, setPublished] = useState(initial.assets);
  const [draft, setDraft] = useState(initial.values);
  const [staged, setStaged] = useState<Staged>({});
  const [removed, setRemoved] = useState<ReadonlySet<BrandAssetKind>>(new Set());
  const [errors, setErrors] = useState<DraftErrors>({});
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const inputs = useRef<Partial<Record<BrandAssetKind, HTMLInputElement | null>>>({});

  const dirty = isDirty(draft, saved, staged, removed);
  const { dialog: unsavedDialog } = useUnsavedChanges(dirty);

  // Object URLs for staged files must be released.
  const stagedRef = useRef(staged);
  stagedRef.current = staged;
  useEffect(() => () => Object.values(stagedRef.current).forEach((s) => s && URL.revokeObjectURL(s.previewUrl)), []);

  const publishedUrls = useMemo(() => Object.fromEntries(published.map((a) => [a.kind, a.url])) as Partial<Record<BrandAssetKind, string>>, [published]);
  const mascotMeta = published.find((a) => a.kind === "login_mascot");
  const stagedMascot = staged.login_mascot;
  const mascotSize = stagedMascot ? (stagedMascot.width && stagedMascot.height ? { width: stagedMascot.width, height: stagedMascot.height } : null) : mascotMeta ? { width: mascotMeta.width, height: mascotMeta.height } : null;
  const preview = useMemo(
    () => previewConfig(draft, publishedUrls, staged, removed, mascotSize),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mascotSize is derived from staged/published, which are listed
    [draft, publishedUrls, staged, removed, mascotMeta, stagedMascot?.width, stagedMascot?.height]
  );

  const set = <K extends keyof BrandingDraft>(key: K, value: BrandingDraft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setErrors((e) => ({ ...e, [key]: undefined }));
    setStatus(null);
  };

  function stage(kind: BrandAssetKind, file: File | undefined) {
    if (!file) return;
    const problem = fileProblem(kind, file, Number.isInteger(draft.mascotMaxMb) ? draft.mascotMaxMb : saved.mascotMaxMb);
    if (problem) {
      setErrors((e) => ({ ...e, [kind]: problem }));
      if (inputs.current[kind]) inputs.current[kind]!.value = "";
      return;
    }
    const previewUrl = URL.createObjectURL(file);
    setStaged((s) => {
      if (s[kind]) URL.revokeObjectURL(s[kind]!.previewUrl);
      return { ...s, [kind]: { file, previewUrl } };
    });
    if (kind === "login_mascot") {
      // The picture's size, for the animation preview's cell shape (the server re-checks the real file).
      const img = new window.Image();
      img.onload = () => setStaged((s) => (s.login_mascot?.previewUrl === previewUrl ? { ...s, login_mascot: { ...s.login_mascot, width: img.naturalWidth, height: img.naturalHeight } } : s));
      img.src = previewUrl;
    }
    setRemoved((r) => new Set([...r].filter((k) => k !== kind)));
    setErrors((e) => ({ ...e, [kind]: undefined }));
    setStatus(null);
  }

  function unstage(kind: BrandAssetKind) {
    setStaged((s) => {
      if (s[kind]) URL.revokeObjectURL(s[kind]!.previewUrl);
      const { [kind]: _drop, ...rest } = s;
      void _drop;
      return rest;
    });
    if (inputs.current[kind]) inputs.current[kind]!.value = "";
  }

  function stageRemoval(kind: BrandAssetKind) {
    unstage(kind);
    if (publishedUrls[kind]) setRemoved((r) => new Set([...r, kind]));
    setErrors((e) => ({ ...e, [kind]: undefined }));
    setStatus(null);
  }

  function discard() {
    Object.values(staged).forEach((s) => s && URL.revokeObjectURL(s.previewUrl));
    for (const k of BRAND_ASSET_KINDS) if (inputs.current[k]) inputs.current[k]!.value = "";
    setDraft(saved);
    setStaged({});
    setRemoved(new Set());
    setErrors({});
    setStatus(null);
  }

  async function save() {
    const found = validateDraft(draft);
    if (Object.keys(found).length > 0) {
      setErrors(found);
      setStatus({ kind: "error", text: "Nothing was saved. Fix the highlighted fields." });
      return;
    }
    setSaving(true);
    setStatus(null);
    try {
      const body = new FormData();
      body.set("fields", JSON.stringify(changedFields(draft, saved)));
      body.set("remove", JSON.stringify([...removed]));
      for (const k of BRAND_ASSET_KINDS) if (staged[k]) body.set(k, staged[k]!.file);
      const res = await fetch("/api/settings/branding", { method: "POST", body });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        const fieldErrors: DraftErrors = {};
        for (const [key, message] of Object.entries((data.errors ?? {}) as Record<string, string>)) {
          const field = (Object.keys(DRAFT_KEYS) as (keyof BrandingDraft)[]).find((f) => DRAFT_KEYS[f] === key);
          if (field) fieldErrors[field] = message;
          else if ((BRAND_ASSET_KINDS as readonly string[]).includes(key)) fieldErrors[key as BrandAssetKind] = message;
        }
        setErrors(fieldErrors);
        setStatus({ kind: "error", text: data.message ?? (res.status === 403 ? "You do not have permission to change branding." : "Nothing was saved. Please try again.") });
        return;
      }
      // Persisted: only now do the saved copy, the confirmation and the header/favicon reflect it.
      const fresh = await fetch("/api/settings/branding", { cache: "no-store" }).then((r) => r.json());
      if (fresh?.success) setPublished(fresh.assets);
      Object.values(staged).forEach((s) => s && URL.revokeObjectURL(s.previewUrl));
      setSaved(normalizeDraft(draft));
      setDraft((d) => normalizeDraft(d));
      setStaged({});
      setRemoved(new Set());
      setErrors({});
      setStatus({ kind: "ok", text: data.changed?.length ? "Branding saved." : "Nothing to save." });
      router.refresh();
    } catch {
      setStatus({ kind: "error", text: "Network error. Nothing was confirmed saved; please try again." });
    } finally {
      setSaving(false);
    }
  }

  // What the admin should know about their choices (the page adapts; nothing is rejected for being unreadable).
  const brandText = HEX_COLOR.test(draft.primaryColor) ? describeBrandText(draft.primaryColor) : null;
  const hasDarkLogo = !removed.has("logo_dark") && Boolean(staged.logo_dark || publishedUrls.logo_dark);
  const hintFor = (kind: BrandAssetKind) =>
    kind === "logo_dark" && !hasDarkLogo && draft.theme !== "light"
      ? "No dark logo yet: on the dark login page the light logo is shown on a white background so it stays readable. Upload one to replace that."
      : ASSET_COPY[kind].hint;

  const setContact = (i: number, patch: Partial<SupportContact>) => {
    setDraft((d) => ({ ...d, supportContacts: d.supportContacts.map((c, j) => (j === i ? { ...c, ...patch } : c)) }));
    setErrors((e) => ({ ...e, supportContacts: undefined }));
    setStatus(null);
  };
  const addContact = () => setDraft((d) => ({ ...d, supportContacts: [...d.supportContacts, { name: "", url: "" }] }));
  const removeContact = (i: number) => {
    setDraft((d) => ({ ...d, supportContacts: d.supportContacts.filter((_, j) => j !== i) }));
    setErrors((e) => ({ ...e, supportContacts: undefined }));
  };

  const textField = (key: TextKey, id: string, label: string, hint: string, max: number) => (
    <Field id={id} label={label} hint={`${hint} Up to ${max} characters.`} error={errors[key]}>
      <input id={id} className={INPUT} value={draft[key]} onChange={(e) => set(key, e.target.value as never)} aria-invalid={Boolean(errors[key])} aria-describedby={describe(id, "x", errors[key])} />
    </Field>
  );

  const numField = (key: { [K in keyof BrandingDraft]: BrandingDraft[K] extends number ? K : never }[keyof BrandingDraft], id: string, label: string, min: number, max: number, hint?: string) => (
    <Field id={id} label={label} hint={hint ?? `Whole number, ${min}–${max}.`} error={errors[key]}>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        className={INPUT}
        value={Number.isNaN(draft[key]) ? "" : draft[key]}
        onChange={(e) => set(key, (e.target.value === "" ? NaN : Number(e.target.value)) as never)}
        aria-invalid={Boolean(errors[key])}
        aria-describedby={describe(id, "x", errors[key])}
      />
    </Field>
  );

  const errorList = Object.values(errors).filter(Boolean) as string[];

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      noValidate
      className="space-y-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Branding &amp; Appearance</h1>
          <p className="text-sm text-slate-500 mt-1 max-w-xl">
            Name, logo, colours and login page. Until you save, the application keeps its built-in look.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {dirty && !saving && (
            <span className="text-xs font-medium text-amber-700" id="unsaved-note">
              Unsaved changes
            </span>
          )}
          <button type="button" onClick={discard} disabled={!dirty || saving} className={BTN_GHOST}>
            Discard changes
          </button>
          <button
            type="submit"
            disabled={!dirty || saving}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
          >
            {saving ? "Saving…" : "Save changes"}
          </button>
        </div>
      </div>

      <div aria-live="polite" role="status" className="empty:hidden">
        {status?.kind === "ok" && <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{status.text}</p>}
      </div>
      {status?.kind === "error" && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          <p className="font-medium">{status.text}</p>
          {errorList.length > 0 && (
            <ul className="mt-1 list-disc pl-5">
              {errorList.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:items-start">
        <div className="space-y-6">
          <section className={CARD} aria-labelledby="brand-identity">
            <h2 id="brand-identity" className="text-base font-semibold text-slate-900">
              Identity
            </h2>
            <p className="text-sm text-slate-500 mt-0.5">The names visitors see on the login page, and the name in the header and browser tab.</p>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <Field id="brand-name" label="Application name" hint={`Up to ${BRANDING_LIMITS.name} characters.`} error={errors.name}>
                <input id="brand-name" className={INPUT} value={draft.name} maxLength={BRANDING_LIMITS.name + 20} onChange={(e) => set("name", e.target.value)} aria-invalid={Boolean(errors.name)} aria-describedby={describe("brand-name", `x`, errors.name)} required />
              </Field>
              <Field id="brand-subtitle" label="Subtitle" hint={`Under the name. Up to ${BRANDING_LIMITS.subtitle} characters; may be empty.`} error={errors.subtitle}>
                <input id="brand-subtitle" className={INPUT} value={draft.subtitle} onChange={(e) => set("subtitle", e.target.value)} aria-invalid={Boolean(errors.subtitle)} aria-describedby={describe("brand-subtitle", "x", errors.subtitle)} />
              </Field>
              <Field id="brand-org" label="Organization name (optional)" hint={`Shown above the name. Up to ${BRANDING_LIMITS.orgName} characters.`} error={errors.orgName}>
                <input id="brand-org" className={INPUT} value={draft.orgName} onChange={(e) => set("orgName", e.target.value)} aria-invalid={Boolean(errors.orgName)} aria-describedby={describe("brand-org", "x", errors.orgName)} />
              </Field>
              <Field id="brand-footer" label="Login footer text" hint={`Small text under the login card. Up to ${BRANDING_LIMITS.footer} characters.`} error={errors.footer}>
                <input id="brand-footer" className={INPUT} value={draft.footer} onChange={(e) => set("footer", e.target.value)} aria-invalid={Boolean(errors.footer)} aria-describedby={describe("brand-footer", "x", errors.footer)} />
              </Field>
            </div>
          </section>

          <section className={CARD} aria-labelledby="brand-login-content">
            <h2 id="brand-login-content" className="text-base font-semibold text-slate-900">
              Login page content
            </h2>
            <p className="text-sm text-slate-500 mt-0.5">The wording on the sign-in page. Leave an optional field empty to hide that element. The mascot picture is under Logo &amp; images.</p>

            <h3 className="mt-5 text-sm font-semibold text-slate-800">Left panel</h3>
            <div className="mt-3">
              <label className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50/50 p-4">
                <input
                  id="brand-hero-enabled"
                  type="checkbox"
                  checked={draft.heroEnabled}
                  onChange={(e) => set("heroEnabled", e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-emerald-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
                />
                <span>
                  <span className="block text-sm font-semibold text-slate-800">Show the left panel</span>
                  <span className="mt-1 block text-xs text-slate-500">
                    The badge, headline, tagline and mascot beside the sign-in card. Turn it off to show only the card. Your text and mascot are kept, so you can turn it back on.
                  </span>
                </span>
              </label>
            </div>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              {textField("heroBadge", "brand-hero-badge", "Badge", "Small pill above the headline.", BRANDING_LIMITS.heroBadge)}
              {textField("heroTagline", "brand-hero-tagline", "Tagline", "Sentence under the headline.", BRANDING_LIMITS.heroTagline)}
              {textField("heroTitle1", "brand-hero-title-1", "Headline, first line", "Dark text.", BRANDING_LIMITS.heroTitle)}
              {textField("heroTitle2", "brand-hero-title-2", "Headline, second line", "Shown in the brand gradient.", BRANDING_LIMITS.heroTitle)}
              {textField("mascotLabel", "brand-mascot-label", "Mascot label", "Bold part of the caption under the picture.", BRANDING_LIMITS.mascotLabel)}
              {textField("mascotCaption", "brand-mascot-caption", "Mascot caption", "Lighter part of the caption.", BRANDING_LIMITS.mascotCaption)}
            </div>

            <h3 className="mt-6 text-sm font-semibold text-slate-800">Sign-in card</h3>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              {textField("heading", "brand-heading", "Heading", "Required. The main title of the card.", BRANDING_LIMITS.heading)}
              {textField("versionBadge", "brand-version", "Version badge", "Pill at the top right of the card, e.g. v2.4 Live. Empty hides it.", BRANDING_LIMITS.versionBadge)}
              {textField("intro", "brand-intro", "Intro line (several methods)", "Under the heading when sign-in has tabs (Google and email both on).", BRANDING_LIMITS.intro)}
              {textField("introSingle", "brand-intro-single", "Intro line (one method)", "Under the heading when only one sign-in method is on. Empty hides it.", BRANDING_LIMITS.introSingle)}
              {textField("tabSso", "brand-tab-sso", "SSO tab label", "Shown only when both Google and email sign-in are on.", BRANDING_LIMITS.tab)}
              {textField("tabPassword", "brand-tab-password", "Password tab label", "Shown only when both Google and email sign-in are on.", BRANDING_LIMITS.tab)}
              <div className="sm:col-span-2">{textField("notice", "brand-notice", "Notice", "Green information box under the sign-in buttons. Empty hides it.", BRANDING_LIMITS.notice)}</div>
            </div>

            <fieldset className="mt-6" aria-describedby="brand-contacts-hint">
              <legend className="text-sm font-semibold text-slate-800">Support contacts</legend>
              <p id="brand-contacts-hint" className="mt-1 text-xs text-slate-500">
                Shown as “Support: Name / Name” at the bottom of the card. Each name links to its address when you give one: an email, a Slack or Google Chat
                DM link, or any web page. Leave the link empty for plain text. Up to {CONTACT_LIMITS.max} contacts.
              </p>
              <ul className="mt-3 space-y-2">
                {draft.supportContacts.map((c, i) => (
                  <li key={i} className="grid gap-2 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] sm:items-start">
                    <input aria-label={`Contact ${i + 1} name`} className={INPUT} placeholder="Name" value={c.name} maxLength={CONTACT_LIMITS.name + 20} onChange={(e) => setContact(i, { name: e.target.value })} />
                    <input aria-label={`Contact ${i + 1} link`} className={INPUT} placeholder="Email, or https://… (Slack / Google Chat DM)" value={c.url} spellCheck={false} onChange={(e) => setContact(i, { url: e.target.value })} />
                    <button type="button" className={BTN_GHOST} aria-label={`Remove contact ${i + 1}`} onClick={() => removeContact(i)}>
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
              {errors.supportContacts && (
                <p role="alert" className="mt-2 text-xs text-red-700">
                  {errors.supportContacts}
                </p>
              )}
              <button type="button" className={`${BTN_GHOST} mt-3`} onClick={addContact} disabled={draft.supportContacts.length >= CONTACT_LIMITS.max}>
                Add contact
              </button>
            </fieldset>
          </section>

          <section className={CARD} aria-labelledby="brand-images">
            <h2 id="brand-images" className="text-base font-semibold text-slate-900">
              Logo &amp; images
            </h2>
            <p className="text-sm text-slate-500 mt-0.5">Raster images only (no SVG). Files are checked when you save.</p>
            <div className="mt-4 space-y-5">
              {BRAND_ASSET_KINDS.map((kind) => {
                const shown = removed.has(kind) ? null : staged[kind]?.previewUrl ?? publishedUrls[kind] ?? null;
                const id = `asset-${kind}`;
                const err = errors[kind];
                const meta = published.find((a) => a.kind === kind);
                return (
                  <div key={kind} className="grid gap-3 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-start">
                    <div className="flex h-20 w-28 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50 [background-image:linear-gradient(45deg,#e2e8f0_25%,transparent_25%,transparent_75%,#e2e8f0_75%),linear-gradient(45deg,#e2e8f0_25%,transparent_25%,transparent_75%,#e2e8f0_75%)] [background-position:0_0,6px_6px] [background-size:12px_12px]">
                      {shown ? (
                        // eslint-disable-next-line @next/next/no-img-element -- own asset route or a local blob preview
                        <img src={shown} alt={`${ASSET_COPY[kind].title} preview`} className="max-h-full max-w-full object-contain" />
                      ) : (
                        <span className="text-xs text-slate-400">None</span>
                      )}
                    </div>
                    <div>
                      <label htmlFor={id} className="block text-sm font-medium text-slate-700">
                        {ASSET_COPY[kind].title}
                      </label>
                      <input
                        id={id}
                        ref={(el) => {
                          inputs.current[kind] = el;
                        }}
                        type="file"
                        accept={BRAND_ASSET_RULES[kind].mimes.join(",")}
                        onChange={(e) => stage(kind, e.target.files?.[0])}
                        aria-invalid={Boolean(err)}
                        aria-describedby={err ? `${id}-error` : `${id}-hint`}
                        className="mt-1 block w-full text-sm text-slate-600 file:mr-3 file:rounded-lg file:border file:border-slate-300 file:bg-white file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-slate-700 hover:file:bg-slate-50"
                      />
                      {err ? (
                        <p id={`${id}-error`} className="mt-1 text-xs text-red-700">
                          {err}
                        </p>
                      ) : (
                        <p id={`${id}-hint`} className="mt-1 text-xs text-slate-500">
                          {hintFor(kind)}
                        </p>
                      )}
                      <p className="mt-1 text-xs text-slate-500">
                        {staged[kind] ? `Selected: ${staged[kind]!.file.name} (not saved yet)` : removed.has(kind) ? "Will be removed when you save." : meta ? `Current: ${meta.width}×${meta.height}, ${(meta.bytes / 1024).toFixed(0)} KB` : "Not set."}
                      </p>
                      {(staged[kind] || (publishedUrls[kind] && !removed.has(kind))) && (
                        <div className="mt-2 flex gap-2">
                          {staged[kind] && (
                            <button type="button" onClick={() => unstage(kind)} className={BTN_GHOST}>
                              Clear selection
                            </button>
                          )}
                          {publishedUrls[kind] && !removed.has(kind) && (
                            <button type="button" onClick={() => stageRemoval(kind)} className={BTN_GHOST}>
                              Remove {ASSET_COPY[kind].title.toLowerCase()}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className={CARD} aria-labelledby="brand-mascot">
            <h2 id="brand-mascot" className="text-base font-semibold text-slate-900">
              Login mascot: size limit &amp; animation
            </h2>
            <p className="text-sm text-slate-500 mt-0.5">
              The mascot is an ordinary static image. To animate it, upload a <strong>sprite sheet</strong>: one picture holding a grid of equal frames, one animation per row, played left to right.
            </p>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              {numField("mascotMaxMb", "mascot-max-mb", "Upload size limit (MB)", MASCOT_MAX_MB.min, MASCOT_MAX_MB.max, `Largest mascot file accepted, ${MASCOT_MAX_MB.min}–${MASCOT_MAX_MB.max} MB. Default ${MASCOT_MAX_MB.default} MB. Applies to this image only.`)}
            </div>
            {errors.mascotMaxMb && <p role="alert" className="mt-2 text-xs text-red-700">{errors.mascotMaxMb}</p>}

            <label className="mt-5 flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50/50 p-4">
              <input
                id="mascot-animated"
                type="checkbox"
                checked={draft.mascotAnimated}
                onChange={(e) => set("mascotAnimated", e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-emerald-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
              />
              <span>
                <span className="block text-sm font-semibold text-slate-800">Animate the mascot from a sprite sheet</span>
                <span className="mt-1 block text-xs text-slate-500">
                  Plays one row of the sheet in a loop. If the settings below do not fit the picture, visitors simply see the whole image. Devices set to “reduce motion” see the first frame only.
                </span>
              </span>
            </label>
            {draft.mascotAnimated && (
              <div className="mt-4 space-y-5">
                <div>
                  <h3 className="text-sm font-semibold text-slate-800">Sheet grid</h3>
                  <div className="mt-2 grid gap-4 sm:grid-cols-3">
                    {numField("mascotColumns", "mascot-columns", "Columns", 1, MASCOT_ANIM.gridMax, "Frames across (the widest row).")}
                    {numField("mascotRows", "mascot-rows", "Rows", 1, MASCOT_ANIM.gridMax, "Animations down the sheet.")}
                    {numField("mascotFps", "mascot-fps", "Speed (frames/second)", MASCOT_ANIM.fps.min, MASCOT_ANIM.fps.max, `${MASCOT_ANIM.fps.min}–${MASCOT_ANIM.fps.max}.`)}
                  </div>
                  <p className="mt-2 text-xs text-slate-500">Cell size = picture width ÷ columns, height ÷ rows. The standard pet sheet is 8 columns × 11 rows.</p>
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-slate-800">Always playing (loop)</h3>
                  <div className="mt-2 grid gap-4 sm:grid-cols-2">
                    {numField("mascotIdleRow", "mascot-idle-row", "Row", 0, MASCOT_ANIM.gridMax - 1, "Counted from 0: the top row is 0.")}
                    {numField("mascotIdleFrames", "mascot-idle-frames", "Frames in that row", 1, MASCOT_ANIM.gridMax, "Cells used, from the left.")}
                  </div>
                </div>
                <div>
                  <label className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                    <input
                      id="mascot-action-enabled"
                      type="checkbox"
                      checked={draft.mascotActionEnabled}
                      onChange={(e) => set("mascotActionEnabled", e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
                    />
                    Play another clip when the mascot is clicked
                  </label>
                  {draft.mascotActionEnabled && (
                    <div className="mt-2 grid gap-4 sm:grid-cols-2">
                      {numField("mascotActionRow", "mascot-action-row", "Row", 0, MASCOT_ANIM.gridMax - 1, "Counted from 0.")}
                      {numField("mascotActionFrames", "mascot-action-frames", "Frames in that row", 1, MASCOT_ANIM.gridMax, "Plays once, then goes back to the loop.")}
                    </div>
                  )}
                </div>
                {!mascotSize && <p className="text-xs text-amber-700">Upload a mascot picture above to see the animation in the preview.</p>}
              </div>
            )}
          </section>

          <section className={CARD} aria-labelledby="brand-colors">
            <h2 id="brand-colors" className="text-base font-semibold text-slate-900">
              Colours &amp; theme
            </h2>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <Field id="brand-primary" label="Primary brand colour" hint={brandText ? `Logo tile and buttons. Button text will be ${brandText.text} (${brandText.ratio.toFixed(1)}:1 contrast, WCAG AA).` : "Logo tile and buttons."} error={errors.primaryColor}>
                <div className="flex items-center gap-2">
                  <input type="color" aria-label="Pick primary brand colour" value={/^#[0-9a-f]{6}$/i.test(draft.primaryColor) ? draft.primaryColor : DEFAULT_PRIMARY} onChange={(e) => set("primaryColor", e.target.value)} className="h-9 w-11 shrink-0 cursor-pointer rounded border border-slate-300 bg-white p-0.5" />
                  <input id="brand-primary" className={`${INPUT} font-mono`} value={draft.primaryColor} onChange={(e) => set("primaryColor", e.target.value)} aria-invalid={Boolean(errors.primaryColor)} aria-describedby={describe("brand-primary", "x", errors.primaryColor)} spellCheck={false} />
                </div>
              </Field>
              <Field id="brand-bg" label="Login background colour" hint="Behind the login card (and under the background image, if any)." error={errors.backgroundColor}>
                <div className="flex items-center gap-2">
                  <input type="color" aria-label="Pick login background colour" value={/^#[0-9a-f]{6}$/i.test(draft.backgroundColor) ? draft.backgroundColor : "#f1f5f9"} onChange={(e) => set("backgroundColor", e.target.value)} className="h-9 w-11 shrink-0 cursor-pointer rounded border border-slate-300 bg-white p-0.5" />
                  <input id="brand-bg" className={`${INPUT} font-mono`} value={draft.backgroundColor} onChange={(e) => set("backgroundColor", e.target.value)} aria-invalid={Boolean(errors.backgroundColor)} aria-describedby={describe("brand-bg", "x", errors.backgroundColor)} spellCheck={false} />
                </div>
              </Field>
              <Field id="brand-theme" label="Login page theme" hint="Applies to the login page only. System follows each visitor's device setting.">
                <select id="brand-theme" className={INPUT} value={draft.theme} onChange={(e) => set("theme", e.target.value as BrandingDraft["theme"])} aria-describedby="brand-theme-hint">
                  <option value="light">Light</option>
                  <option value="dark">Dark</option>
                  <option value="system">System</option>
                </select>
              </Field>
            </div>
          </section>
        </div>

        <aside className={`${CARD} lg:sticky lg:top-20`} aria-labelledby="brand-preview-title">
          <h2 id="brand-preview-title" className="text-base font-semibold text-slate-900">
            Login preview
          </h2>
          <p className="text-sm text-slate-500 mt-0.5">How the login page will look with your current, unsaved settings.</p>
          {/* The same component the real login page renders. Inert: it cannot be focused, typed into or submitted. */}
          <div className="mt-4 overflow-hidden rounded-xl border border-slate-200" inert aria-hidden="true" data-testid="login-preview">
            <LoginForm config={preview} preview compact />
          </div>
        </aside>
      </div>
      {unsavedDialog}
    </form>
  );
}
