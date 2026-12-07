import type { PublicLoginConfig } from "@/lib/config/authConfig";
import { DEFAULT_PRIMARY } from "@/lib/branding/color";

/**
 * What the login page looks like with no saved branding, or when the configuration cannot be read: the
 * built-in sign-in page. A test keeps these in step with the defaults in authConfig.ts.
 */
export const DEFAULT_LOGIN_CONFIG: PublicLoginConfig = {
  app: { name: "Performance Dashboard", subtitle: "Sign in to continue", orgName: "", footer: "Allofresh · Performance Module" },
  theme: { mode: "light", primaryColor: DEFAULT_PRIMARY, backgroundColor: "#f1f5f9" },
  assets: { logoLight: null, logoDark: null, favicon: null, loginBackground: null, loginMascot: null },
  content: {
    heroEnabled: true,
    heroBadge: "AlloFresh Performance Portal",
    heroTitle1: "Momus",
    heroTitle2: "Performance",
    heroTagline: "Track analytics, manage team metrics, and boost operational efficiency seamlessly.",
    mascotLabel: "Official Mascot",
    mascotCaption: "Momus AI Assistant",
    heading: "Sign in",
    intro: "Select your preferred method to access your dashboard",
    versionBadge: "",
    tabSso: "SSO Quick Access",
    tabPassword: "Email & Password",
    notice: "",
    introSingle: "Sign in to access your dashboard",
    supportContacts: [],
  },
  methods: { password: true, google: false },
  registration: { mode: "disabled" },
  legal: { termsVersion: null, privacyVersion: null },
  mascotAnim: null,
};
