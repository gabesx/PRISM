import type { ReactNode } from "react";
import type { PublicLoginConfig } from "@/lib/config/authConfig";
import { DEFAULT_LOGIN_CONFIG } from "@/lib/branding/loginDefaults";
import MascotSprite from "@/components/login/MascotSprite";
import { focusColor, hoverColor, mutedTextOn, readableOn } from "@/lib/branding/color";

/**
 * The login page's frame: background, card, logo, names and footer, from the public login config. The real page and the
 * live preview in Settings both render this component, so what an admin previews is what visitors get. It holds no
 * state and no hooks, so it renders on the server and in the browser alike.
 *
 * Theme applies to this page only. Light is the default and today's look; dark and "system" (follow the visitor's
 * setting, in CSS, so there is no flash) restyle the card and background. The app itself stays light.
 */

const STATIC_CSS = `
.lv-root{--lv-card:#fff;--lv-text:#0f172a;--lv-muted:#64748b;--lv-label:#334155;--lv-border:#cbd5e1;--lv-input:#fff;--lv-link:#047857;--lv-focus:var(--lv-focus-light);--lv-footer:var(--lv-footer-light);--lv-grad-a:var(--lv-brand);--lv-grad-b:#15803d;background-color:var(--lv-bg-light)}
.lv-root[data-mode="dark"]{--lv-card:#0f172a;--lv-text:#f1f5f9;--lv-muted:#94a3b8;--lv-label:#cbd5e1;--lv-border:#334155;--lv-input:#1e293b;--lv-link:#34d399;--lv-focus:var(--lv-focus-dark);--lv-footer:var(--lv-footer-dark);--lv-grad-a:color-mix(in srgb,var(--lv-brand) 45%,#fff);--lv-grad-b:#4ade80;background-color:var(--lv-bg-dark)}
@media (prefers-color-scheme:dark){.lv-root[data-mode="system"]{--lv-card:#0f172a;--lv-text:#f1f5f9;--lv-muted:#94a3b8;--lv-label:#cbd5e1;--lv-border:#334155;--lv-input:#1e293b;--lv-link:#34d399;--lv-focus:var(--lv-focus-dark);--lv-footer:var(--lv-footer-dark);--lv-grad-a:color-mix(in srgb,var(--lv-brand) 45%,#fff);--lv-grad-b:#4ade80;background-color:var(--lv-bg-dark)}}
.lv-logo-dark{display:none}
.lv-root[data-mode="dark"] .lv-logo-light.lv-has-dark{display:none}
.lv-root[data-mode="dark"] .lv-logo-dark{display:block}
.lv-root[data-mode="dark"] .lv-plate{background:#fff;border-radius:.75rem;padding:.5rem .75rem}
@media (prefers-color-scheme:dark){.lv-root[data-mode="system"] .lv-logo-light.lv-has-dark{display:none}.lv-root[data-mode="system"] .lv-logo-dark{display:block}.lv-root[data-mode="system"] .lv-plate{background:#fff;border-radius:.75rem;padding:.5rem .75rem}}
`;

/** Dark mode over the built-in light-grey page colour would look wrong, so an unchanged default gets a dark page instead. */
const DEFAULT_PAGE = DEFAULT_LOGIN_CONFIG.theme.backgroundColor;
const DARK_PAGE = "#0b1220";

// Only our own asset route (or, in the preview, a blob URL of a file just picked) may reach a CSS url() or an <img>.
const OWN_ASSET = /^\/api\/public\/brand\/[a-z_]+\?v=[0-9a-f]{12}$/;
const safeAsset = (url: string | null | undefined, allowBlob: boolean): string | null =>
  url && (OWN_ASSET.test(url) || (allowBlob && /^blob:[A-Za-z0-9:/._-]+$/.test(url))) ? url : null;

export default function LoginView({
  config,
  children,
  compact = false,
  preview = false,
  hero = false,
}: {
  config: PublicLoginConfig;
  /** The form (or its preview twin). */
  children: ReactNode;
  /** Fit a box (the Settings preview) instead of the whole viewport. */
  compact?: boolean;
  /** Preview only: accepts blob: URLs for images that are picked but not saved yet, and avoids a second page-level h1. */
  preview?: boolean;
  /** Show the left-hand hero panel (badge, headline, tagline, mascot) beside the card. The sign-in page does; the account-link page does not. */
  hero?: boolean;
}) {
  const { app, theme, assets } = config;
  const logoLight = safeAsset(assets.logoLight, preview);
  const logoDark = safeAsset(assets.logoDark, preview);
  const background = safeAsset(assets.loginBackground, preview);
  const mascot = safeAsset(assets.loginMascot, preview);
  const c = config.content;
  const showHero = hero && c.heroEnabled && Boolean(c.heroBadge || c.heroTitle1 || c.heroTitle2 || c.heroTagline || mascot);
  const Title = preview ? "div" : "h1";
  const hover = hoverColor(theme.primaryColor);
  const bgDark = theme.backgroundColor.toLowerCase() === DEFAULT_PAGE ? DARK_PAGE : theme.backgroundColor;
  const style = {
    "--lv-brand": theme.primaryColor,
    "--lv-brand-hover": hover,
    // The label on the brand colour adapts to it (white or dark), so any chosen colour stays readable (WCAG AA, 4.5:1).
    "--lv-on-brand": readableOn(theme.primaryColor),
    "--lv-on-brand-hover": readableOn(hover),
    "--lv-bg-light": theme.backgroundColor,
    "--lv-bg-dark": bgDark,
    // Focus rings and footer text are chosen against the surface they sit on, in each mode.
    "--lv-focus-light": focusColor(theme.primaryColor, "#ffffff"),
    "--lv-focus-dark": focusColor(theme.primaryColor, "#0f172a"),
    "--lv-footer-light": mutedTextOn(theme.backgroundColor, "#64748b"),
    "--lv-footer-dark": mutedTextOn(bgDark, "#94a3b8"),
    ...(background ? { backgroundImage: `url("${background}")`, backgroundSize: "cover", backgroundPosition: "center" } : {}),
  } as React.CSSProperties;

  return (
    <div
      className={`lv-root @container flex items-center justify-center px-4 ${compact ? "min-h-[34rem] py-8" : "min-h-screen py-8"}`}
      data-mode={theme.mode}
      style={style}
    >
      <style>{STATIC_CSS}</style>
      <div className={showHero ? "w-full max-w-md space-y-8 @4xl:grid @4xl:max-w-6xl @4xl:grid-cols-[minmax(0,1fr)_28rem] @4xl:items-center @4xl:gap-16 @4xl:space-y-0" : "w-full max-w-md"}>
        {showHero && (
          <section
            aria-label={`About ${app.name}`}
            // Over a background image the page colour is not known, so the text gets a frosted, card-coloured backing to stay readable.
            className={`min-w-0 ${background ? "rounded-3xl bg-[color-mix(in_srgb,var(--lv-card)_60%,transparent)] p-6 shadow-xl backdrop-blur-sm @4xl:p-10" : ""}`}
          >
            {c.heroBadge && (
              <p className="mb-5 inline-flex items-center gap-2 rounded-full border border-[var(--lv-border)] bg-[color-mix(in_srgb,var(--lv-card)_70%,transparent)] px-4 py-1.5 text-sm font-medium text-[var(--lv-text)] shadow-sm">
                <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[var(--lv-brand)]" />
                {c.heroBadge}
              </p>
            )}
            {(c.heroTitle1 || c.heroTitle2) && (
              <p className="text-5xl font-extrabold leading-[1.05] tracking-tight text-[var(--lv-text)] @4xl:text-7xl">
                {c.heroTitle1 && <span className="block">{c.heroTitle1}</span>}
                {c.heroTitle2 && <span className="block bg-[linear-gradient(90deg,var(--lv-grad-a),var(--lv-grad-b))] bg-clip-text pb-1 text-transparent">{c.heroTitle2}</span>}
              </p>
            )}
            {c.heroTagline && <p className="mt-5 max-w-xl text-lg leading-relaxed text-[var(--lv-muted)]">{c.heroTagline}</p>}
            {mascot && (
              <figure className="mt-8 max-w-xs @4xl:max-w-sm">
                <div className="overflow-hidden rounded-[2rem] border border-[var(--lv-border)] bg-[color-mix(in_srgb,var(--lv-card)_60%,transparent)] p-3 shadow-xl">
                  {config.mascotAnim ? (
                    <MascotSprite src={mascot} anim={config.mascotAnim} alt={[c.mascotLabel, c.mascotCaption].filter(Boolean).join(" – ")} />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element -- our own bounded asset route
                    <img src={mascot} alt={[c.mascotLabel, c.mascotCaption].filter(Boolean).join(" – ")} className="mx-auto max-h-96 w-full rounded-3xl object-cover" />
                  )}
                </div>
                {(c.mascotLabel || c.mascotCaption) && (
                  <figcaption className="relative -mt-5 mx-auto w-fit max-w-full rounded-full border border-[var(--lv-border)] bg-[var(--lv-card)] px-5 py-2 text-sm text-[var(--lv-muted)] shadow-md">
                    {c.mascotLabel && <strong className="font-semibold text-[var(--lv-text)]">{c.mascotLabel}</strong>}
                    {c.mascotLabel && c.mascotCaption && <span aria-hidden="true"> · </span>}
                    {c.mascotCaption}
                  </figcaption>
                )}
              </figure>
            )}
          </section>
        )}
        <div>
          <div className={`rounded-3xl p-6 shadow-xl sm:p-8 ${background ? "bg-[color-mix(in_srgb,var(--lv-card)_60%,transparent)] backdrop-blur-sm" : "bg-[var(--lv-card)]"}`}>
            <div className="mb-6 flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-4">
                {logoLight ? (
                  // With no dark logo, dark mode shows the light one on a white plate, so it is never lost against the dark card.
                  <span className={`lv-logo-frame ${logoDark ? "" : "lv-plate"} inline-flex shrink-0`}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- our own bounded asset route */}
                    <img src={logoLight} alt="" className={`lv-logo-light ${logoDark ? "lv-has-dark" : ""} h-14 w-auto max-w-[9rem] object-contain`} />
                    {logoDark && (
                      // eslint-disable-next-line @next/next/no-img-element -- our own bounded asset route
                      <img src={logoDark} alt="" className="lv-logo-dark h-14 w-auto max-w-[9rem] object-contain" />
                    )}
                  </span>
                ) : (
                  <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[var(--lv-brand)] text-2xl font-bold text-[color:var(--lv-on-brand)] shadow-md" aria-hidden="true">
                    {app.name.trim().charAt(0).toUpperCase() || "P"}
                  </div>
                )}
                <div className="min-w-0">
                  {app.orgName && <p className="text-xs font-medium uppercase tracking-wide text-[var(--lv-muted)]">{app.orgName}</p>}
                  <Title className="text-2xl font-bold leading-tight text-[var(--lv-text)]">{app.name}</Title>
                  {app.subtitle && <p className="text-sm text-[var(--lv-muted)]">{app.subtitle}</p>}
                </div>
              </div>
              {hero && c.versionBadge && (
                <span className="shrink-0 rounded-full border border-[color-mix(in_srgb,var(--lv-brand)_30%,transparent)] bg-[color-mix(in_srgb,var(--lv-brand)_8%,transparent)] px-3 py-1 text-xs font-semibold text-[var(--lv-text)]">{c.versionBadge}</span>
              )}
            </div>
            {children}
          </div>
          {app.footer && (
            <p className="mt-4 text-center text-xs text-[color:var(--lv-footer)]">
              {/* over a background image the page colour is not known, so the text gets a card-coloured backing to stay readable */}
              <span className={background ? "inline-block rounded-md bg-[color-mix(in_srgb,var(--lv-card)_85%,transparent)] px-2 py-1 text-[color:var(--lv-muted)]" : undefined}>{app.footer}</span>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
