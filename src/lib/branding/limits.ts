/** Text limits for the branding fields, shared by the server validators and the form so they cannot drift. */
export const BRANDING_LIMITS = {
  name: 60,
  subtitle: 100,
  orgName: 80,
  footer: 160,
  // Login page content
  heroBadge: 60,
  heroTitle: 40,
  heroTagline: 200,
  mascotLabel: 40,
  mascotCaption: 60,
  heading: 40,
  intro: 120,
  versionBadge: 30,
  tab: 30,
  notice: 200,
  introSingle: 120,
} as const;

/** The login mascot's upload cap is an administrator setting (whole megabytes) inside these bounds; the built-in default is 5 MB. */
export const MASCOT_MAX_MB = { min: 1, max: 16, default: 5 } as const;
export const mascotMaxBytes = (mb: number): number => mb * 1024 * 1024;

/** Sprite-sheet animation of the login mascot: bounds of each setting (shared by the server validators and the form). */
export const MASCOT_ANIM = { gridMax: 32, fps: { min: 1, max: 30, default: 6 } } as const;
