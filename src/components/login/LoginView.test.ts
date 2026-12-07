import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {} }) }));
const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const { default: LoginForm } = await import("./LoginForm");
const { DEFAULT_LOGIN_CONFIG } = await import("@/lib/branding/loginDefaults");
const { AUTH_CONFIG_DEFS } = await import("@/lib/config/authConfig");

const render = (config = DEFAULT_LOGIN_CONFIG, props: { preview?: boolean; compact?: boolean } = {}) => renderToStaticMarkup(createElement(LoginForm, { config, ...props }));
const withConfig = (patch: Partial<typeof DEFAULT_LOGIN_CONFIG>) => ({ ...DEFAULT_LOGIN_CONFIG, ...patch });

describe("built-in login page (no saved branding, or branding unreadable)", () => {
  it("shows today's page: P tile, Performance Dashboard, Sign in to continue, the Allofresh footer, terms line", () => {
    const html = render();
    expect(html).toContain(">P</div>");
    expect(html).toContain("Performance Dashboard");
    expect(html).toContain("Sign in to continue");
    expect(html).toContain("Allofresh · Performance Module");
    expect(html).toContain("By signing in you agree to the");
    expect(html).toContain('href="/terms"');
    expect(html).toContain("--lv-brand:#047857"); // emerald-700: white text on it is AA (5.5:1)
    expect(html).toContain("--lv-on-brand:#ffffff");
    expect(html).toContain("--lv-bg-light:#f1f5f9");
    expect(html).toContain('data-mode="light"');
    expect(html).not.toContain("<img");
  });

  it("the sign-in content defaults match the registry defaults", () => {
    const d = (k: string) => AUTH_CONFIG_DEFS.find((x) => x.key === k)!.default;
    expect(DEFAULT_LOGIN_CONFIG.content).toEqual({
      heroEnabled: d("branding.login_hero_enabled"), heroBadge: d("branding.login_hero_badge"), heroTitle1: d("branding.login_hero_title_1"), heroTitle2: d("branding.login_hero_title_2"), heroTagline: d("branding.login_hero_tagline"),
      mascotLabel: d("branding.login_mascot_label"), mascotCaption: d("branding.login_mascot_caption"), heading: d("branding.login_heading"), intro: d("branding.login_intro"),
      introSingle: d("branding.login_intro_single"), versionBadge: d("branding.login_version_badge"), tabSso: d("branding.login_tab_sso"), tabPassword: d("branding.login_tab_password"), notice: d("branding.login_notice"), supportContacts: d("branding.login_support_contacts"),
    });
  });

  it("the defaults in loginDefaults.ts match the registry defaults in authConfig.ts", () => {
    const d = (k: string) => AUTH_CONFIG_DEFS.find((x) => x.key === k)!.default;
    expect(DEFAULT_LOGIN_CONFIG.app).toEqual({ name: d("branding.app_name"), subtitle: d("branding.subtitle"), orgName: d("branding.org_name"), footer: d("branding.login_footer") });
    expect(DEFAULT_LOGIN_CONFIG.theme).toEqual({ mode: d("branding.theme"), primaryColor: d("branding.primary_color"), backgroundColor: d("branding.login_background_color") });
  });
});

describe("branded login page", () => {
  const branded = withConfig({
    app: { name: "Acme Perf", subtitle: "Welcome back", orgName: "Acme Inc", footer: "© Acme" },
    theme: { mode: "light", primaryColor: "#1a2b3c", backgroundColor: "#e0f2fe" },
    assets: { logoLight: "/api/public/brand/logo_light?v=0123456789ab", logoDark: null, favicon: null, loginBackground: "/api/public/brand/login_background?v=abcdef012345", loginMascot: null },
  });

  it("the label on the brand colour adapts: white on dark colours, dark on light ones — the colour itself is kept", () => {
    const dark = render(withConfig({ theme: { ...DEFAULT_LOGIN_CONFIG.theme, primaryColor: "#1a2b3c" } }));
    expect(dark).toContain("--lv-brand:#1a2b3c");
    expect(dark).toContain("--lv-on-brand:#ffffff");
    const light = render(withConfig({ theme: { ...DEFAULT_LOGIN_CONFIG.theme, primaryColor: "#ffd60a" } }));
    expect(light).toContain("--lv-brand:#ffd60a"); // not darkened to suit white text
    expect(light).toContain("--lv-on-brand:#0f172a");
    expect(light).not.toMatch(/text-white/); // no hard-coded white label left on the button or tile
  });

  it("sets focus-ring and footer colours for both modes, from the brand and page colours", () => {
    const html = render(withConfig({ theme: { mode: "system", primaryColor: "#ffd60a", backgroundColor: "#ffffff" } }));
    expect(html).toContain("--lv-focus-light:#0f172a"); // yellow ring would vanish on the white card
    expect(html).toContain("--lv-focus-dark:#ffd60a"); // but stands out on the dark card
    expect(html).toMatch(/--lv-footer-light:#[0-9a-f]{6}/);
    expect(html).toMatch(/--lv-footer-dark:#[0-9a-f]{6}/);
  });

  it("dark logo: a dark variant replaces the light one in dark mode; without one the light logo gets a white plate", () => {
    const light = { ...DEFAULT_LOGIN_CONFIG.assets, logoLight: "/api/public/brand/logo_light?v=0123456789ab" };
    const without = render(withConfig({ theme: { ...DEFAULT_LOGIN_CONFIG.theme, mode: "dark" }, assets: light }));
    expect(without).toContain("lv-plate");
    expect(without).not.toContain('class="lv-logo-dark');
    const withDark = render(withConfig({ theme: { ...DEFAULT_LOGIN_CONFIG.theme, mode: "dark" }, assets: { ...light, logoDark: "/api/public/brand/logo_dark?v=111111111111" } }));
    expect(withDark).not.toMatch(/class="lv-logo-frame\s+lv-plate/);
    expect(withDark).toContain("lv-has-dark");
  });

  it("backs the footer with a readable chip over a background image, and leaves it plain otherwise", () => {
    expect(render(branded)).toContain("inline-block rounded-md");
    expect(render(DEFAULT_LOGIN_CONFIG)).not.toContain("inline-block rounded-md");
  });

  it("renders the saved names, colours, logo, background and footer", () => {
    const html = render(branded);
    expect(html).toContain("Acme Perf");
    expect(html).toContain("Welcome back");
    expect(html).toContain("Acme Inc");
    expect(html).toContain("© Acme");
    expect(html).toContain("--lv-brand:#1a2b3c");
    expect(html).toContain("--lv-bg-light:#e0f2fe");
    expect(html).toContain('src="/api/public/brand/logo_light?v=0123456789ab"');
    expect(html).toContain("url(&quot;/api/public/brand/login_background?v=abcdef012345&quot;)");
    expect(html).not.toContain(">P</div>"); // a logo replaces the letter tile
  });

  it("without a logo uses the first letter of the saved name; empty subtitle, org and footer are omitted", () => {
    const html = render(withConfig({ app: { name: "zeta", subtitle: "", orgName: "", footer: "" } }));
    expect(html).toContain(">Z</div>");
    expect(html).not.toContain("Sign in to continue");
    expect(html).not.toContain("Allofresh");
  });

  it("theme: dark and system set the mode attribute; a dark logo is rendered only when one exists", () => {
    expect(render(withConfig({ theme: { ...DEFAULT_LOGIN_CONFIG.theme, mode: "dark" } }))).toContain('data-mode="dark"');
    expect(render(withConfig({ theme: { ...DEFAULT_LOGIN_CONFIG.theme, mode: "system" } }))).toContain('data-mode="system"');
    const both = render({ ...branded, assets: { ...branded.assets, logoDark: "/api/public/brand/logo_dark?v=111111111111" } });
    expect(both).toContain('class="lv-logo-dark');
    expect(both).toContain("lv-has-dark");
    expect(render(branded)).not.toContain('class="lv-logo-dark');
  });

  it("an unchanged default page colour gets a dark page colour in dark mode; a chosen one is kept", () => {
    expect(render(withConfig({ theme: { ...DEFAULT_LOGIN_CONFIG.theme, mode: "dark" } }))).toContain("--lv-bg-dark:#0b1220");
    expect(render(withConfig({ theme: { mode: "dark", primaryColor: "#047857", backgroundColor: "#112233" } }))).toContain("--lv-bg-dark:#112233");
  });

  it("escapes markup in every saved text field", () => {
    const evil = '<img src=x onerror=alert(1)>"\'</style><script>alert(1)</script>';
    const html = render(withConfig({ app: { name: evil, subtitle: evil, orgName: evil, footer: evil } }));
    expect(html).not.toMatch(/<script>alert|<img src=x/);
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("only ever puts our own asset route into src or CSS url(): anything else is dropped", () => {
    for (const url of ["https://evil.example/x.png", "javascript:alert(1)", "//evil.example/x", "/api/public/brand/logo_light", "/api/public/brand/logo_light?v=XYZ", '/api/public/brand/x?v=0123456789ab");}body{background:red', "blob:http://localhost/abc"]) {
      const html = render(withConfig({ assets: { ...DEFAULT_LOGIN_CONFIG.assets, logoLight: url, loginBackground: url } }));
      expect(html, url).not.toContain("<img");
      expect(html, url).not.toContain("background-image");
    }
  });
});

describe("preview mode", () => {
  it("accepts blob: URLs for files picked but not saved, which the real page refuses", () => {
    const cfg = withConfig({ assets: { ...DEFAULT_LOGIN_CONFIG.assets, logoLight: "blob:http://localhost:3000/3f2c-1" } });
    expect(render(cfg, { preview: true, compact: true })).toContain('src="blob:http://localhost:3000/3f2c-1"');
    expect(render(cfg)).not.toContain("<img");
  });

  it("renders the same frame, with read-only fields, no page-level h1 and prefixed ids", () => {
    const real = render();
    const prev = render(DEFAULT_LOGIN_CONFIG, { preview: true, compact: true });
    expect(real).toContain("<h1");
    expect(real).toContain("<form");
    expect(prev).not.toContain("<h1");
    expect(prev).not.toContain("<form"); // it is rendered inside the branding page's own form, and forms cannot nest
    expect(prev).not.toContain('type="submit"');
    expect(prev).toContain('id="preview-email"');
    expect(prev.match(/readOnly=""|readonly=""/g)?.length).toBe(2); // email, password: shown as on the real page, but not editable
    expect(prev).not.toContain('disabled=""'); // a disabled button would be dimmed and misrepresent the real page
    expect(prev.match(/tabindex="-1"/g)?.length).toBe(3);
    for (const text of ["Performance Dashboard", "Sign in to continue", "Allofresh · Performance Module", "--lv-brand:#047857"]) expect(prev).toContain(text);
  });
});

describe("sign-in page content (hero, card, tabs)", () => {
  const content = { ...DEFAULT_LOGIN_CONFIG.content, versionBadge: "v2.4 Live", notice: "Recommended for staff.", supportContacts: [{ name: "Antia", url: "antia@example.com" }, { name: "Hadi", url: "https://app.slack.com/client/T1/D2" }, { name: "Ku", url: "" }, { name: "Evil", url: "javascript:alert(1)" }] };
  const both = withConfig({ content, methods: { password: true, google: true }, assets: { ...DEFAULT_LOGIN_CONFIG.assets, loginMascot: "/api/public/brand/login_mascot?v=abcdef012345" } });
  const html = renderToStaticMarkup(createElement(LoginForm, { config: both }));

  it("shows the hero text and mascot with its caption from the config", () => {
    expect(html).toContain("AlloFresh Performance Portal");
    expect(html).toContain("Momus");
    expect(html).toContain('src="/api/public/brand/login_mascot?v=abcdef012345"');
    expect(html).toContain("Official Mascot");
    expect(html).toContain("Momus AI Assistant");
  });
  it("renders the card heading, version badge, support line and two sign-in tabs", () => {
    expect(html).toContain("Sign in</h2>");
    expect(html).toContain("v2.4 Live");
    expect(html).toContain("Support:");
    expect(html).toContain('href="mailto:antia@example.com"');
    expect(html).toMatch(/href="https:\/\/app\.slack\.com\/client\/T1\/D2"[^>]*rel="noopener noreferrer"/);
    expect(html).toContain("Ku</strong>"); // no link: plain text
    expect(html).not.toContain("javascript:"); // an unsafe stored link is never rendered as an href
    expect(html).toContain("Evil</strong>");
    expect(html).toContain('role="tablist"');
    expect(html).toContain("SSO Quick Access");
    expect(html).toContain("Email &amp; Password");
  });
  it("shows the notice with the SSO panel, and no password field until its tab is chosen", () => {
    expect(html).toContain("Recommended for staff.");
    expect(html).toContain("Continue with Google");
    expect(html).not.toContain('type="password"');
  });
  it("shows the several-methods intro with tabs, and the one-method intro without", () => {
    expect(html).toContain("Select your preferred method to access your dashboard");
    expect(html).not.toContain("Sign in to access your dashboard");
    const one = renderToStaticMarkup(createElement(LoginForm, { config: withConfig({ methods: { password: true, google: false } }) }));
    expect(one).toContain("Sign in to access your dashboard");
    expect(one).not.toContain("Select your preferred method");
  });
  it("has no tabs when only one method is on, and shows that method directly", () => {
    const pw = renderToStaticMarkup(createElement(LoginForm, { config: withConfig({ content, methods: { password: true, google: false } }) }));
    expect(pw).not.toContain('role="tablist"');
    expect(pw).toContain('type="password"');
  });
  it("hides every optional element that is emptied", () => {
    const empty = { ...DEFAULT_LOGIN_CONFIG.content, heroBadge: "", heroTitle1: "", heroTitle2: "", heroTagline: "", versionBadge: "", notice: "", supportContacts: [] };
    const bare = renderToStaticMarkup(createElement(LoginForm, { config: withConfig({ content: empty }) }));
    expect(bare).not.toContain("Support:");
    expect(bare).not.toContain("AlloFresh Performance Portal");
    expect(bare).not.toContain("About ");
  });
  it("puts a frosted backing behind the hero text when a background image is set, and not otherwise", () => {
    const withBg = renderToStaticMarkup(createElement(LoginForm, { config: withConfig({ assets: { ...DEFAULT_LOGIN_CONFIG.assets, loginBackground: "/api/public/brand/login_background?v=abcdef012345" } }) }));
    expect(withBg).toMatch(/<section[^>]*backdrop-blur/);
    const plain = renderToStaticMarkup(createElement(LoginForm, { config: DEFAULT_LOGIN_CONFIG }));
    expect(plain).not.toMatch(/<section[^>]*backdrop-blur/);
  });
  it("hides the whole left panel when it is switched off, even with text and a mascot set", () => {
    const off = renderToStaticMarkup(createElement(LoginForm, { config: withConfig({ content: { ...DEFAULT_LOGIN_CONFIG.content, heroEnabled: false }, assets: { ...DEFAULT_LOGIN_CONFIG.assets, loginMascot: "/api/public/brand/login_mascot?v=abcdef012345" } }) }));
    expect(off).not.toContain("About ");
    expect(off).not.toContain("AlloFresh Performance Portal");
    expect(off).not.toContain("login_mascot");
    expect(off).toContain("Sign in</h2>"); // the card is still there
    expect(renderToStaticMarkup(createElement(LoginForm, { config: DEFAULT_LOGIN_CONFIG }))).toContain("About ");
  });
});

describe("animated mascot", () => {
  const anim = { columns: 8, rows: 11, fps: 6, width: 1536, height: 2288, idle: { row: 0, frames: 6 }, action: { row: 3, frames: 4 } };
  const url = "/api/public/brand/login_mascot?v=0123456789ab";
  const cfg = (mascotAnim: typeof anim | null) => ({ ...DEFAULT_LOGIN_CONFIG, assets: { ...DEFAULT_LOGIN_CONFIG.assets, loginMascot: url }, mascotAnim });
  const hero = (c: ReturnType<typeof cfg>) => renderToStaticMarkup(createElement(LoginForm, { config: c, hero: true } as never));

  it("a plain <img> without animation settings, a stepped sprite strip with them", () => {
    expect(hero(cfg(null))).toContain(`<img src="${url}"`);
    const html = hero(cfg(anim));
    expect(html).toContain("ms-idle");
    expect(html).not.toContain(`<img src="${url}"`);
    expect(html).toContain("--ms-n:6");
    expect(html).toContain("--ms-dur:1.000s"); // 6 frames at 6 fps
    expect(html).toContain("--ms-x:-75%"); // 6 of 8 cells
    expect(html).toContain("width:800%");
    expect(html).toContain("height:1100%");
    expect(html).toContain("prefers-reduced-motion");
  });

  it("only our own asset URL can reach the CSS url()", () => {
    const html = hero({ ...cfg(anim), assets: { ...DEFAULT_LOGIN_CONFIG.assets, loginMascot: 'https://evil.test/x.png");background:url(' } });
    expect(html).not.toContain("evil.test");
  });
});
