/** Colour helpers shared by the server validators, the login page and the branding form. Pure: no Node or browser APIs. */

export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/**
 * The built-in brand colour: Tailwind emerald-700. White text on it is 5.5:1, which meets WCAG AA for normal text. (The
 * previous built-in, emerald-600 #059669, gave white text only 3.8:1.)
 */
export const DEFAULT_PRIMARY = "#047857";

/** WCAG AA for normal-sized text. */
export const AA_NORMAL = 4.5;
/** WCAG non-text contrast (focus indicators, UI component boundaries). */
export const AA_NON_TEXT = 3;

const WHITE = "#ffffff";
const SLATE_900 = "#0f172a";
const BLACK = "#000000";

function channels(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export function darken(hex: string, amount = 0.12): string {
  return `#${channels(hex)
    .map((v) => Math.round(v * (1 - amount)).toString(16).padStart(2, "0"))
    .join("")}`;
}

/** Hover shade for buttons. */
export const hoverColor = (hex: string): string => darken(hex);

/**
 * The text colour to put on a surface of colour `bg`: white when that is AA, else near-black slate, else pure black.
 * Any colour has at least one that passes (the worst case, a mid grey, is 4.6:1 with black), so the configured brand
 * colour is never altered to make its label readable — the label adapts to the colour.
 */
export function readableOn(bg: string): string {
  for (const fg of [WHITE, SLATE_900, BLACK]) if (contrastRatio(bg, fg) >= AA_NORMAL) return fg;
  return BLACK;
}

/** A colour for text sitting on `bg` directly (no filled surface): the preferred muted tone if it is AA there, else the first stronger one that is. */
export function mutedTextOn(bg: string, preferred: string): string {
  for (const fg of [preferred, "#475569", "#334155", SLATE_900, "#cbd5e1", "#e2e8f0", WHITE, BLACK]) if (contrastRatio(bg, fg) >= AA_NORMAL) return fg;
  return BLACK;
}

/** Focus ring colour: the brand colour where it stands out from the surface it is drawn on (3:1), otherwise the surface's contrasting ink. */
export function focusColor(brand: string, surface: string): string {
  if (contrastRatio(brand, surface) >= AA_NON_TEXT) return brand;
  return contrastRatio(SLATE_900, surface) >= AA_NON_TEXT ? SLATE_900 : WHITE;
}

/** What the branding form tells the admin about a chosen colour. */
export function describeBrandText(brand: string): { text: "white" | "dark"; ratio: number; foreground: string } {
  const foreground = readableOn(brand);
  return { text: foreground === WHITE ? "white" : "dark", ratio: contrastRatio(brand, foreground), foreground };
}

export function hexProblem(value: string): string | null {
  return HEX_COLOR.test(value) ? null : "Use a hex colour like #047857.";
}
