import { getSetting } from "@/lib/settings";
import { PRISM_ACCOUNT_KEY, PRISM_ENABLED_KEY, PRISM_SYNC_ENABLED_KEY } from "./constants";

/** PRISM is dark until an administrator switches it on (settings `prism.enabled`). An unreadable setting means OFF, never on. */
export async function prismEnabled(): Promise<boolean> {
  try {
    return (await getSetting<unknown>(PRISM_ENABLED_KEY)) === true;
  } catch {
    return false;
  }
}

/**
 * Whether people may link their own GitHub account for GitHub Docs (My account > Integrations). Off until an administrator switches it on; an unreadable
 * setting means OFF. Off hides the tab and refuses NEW links; people who already linked keep reading, and can still disconnect.
 */
export async function docsLinkingEnabled(): Promise<boolean> {
  try {
    return (await getSetting<unknown>("prism.docs.user_link_enabled")) === true;
  } catch {
    return false;
  }
}

/** Pull request synchronisation: off until an administrator switches it on (and the installation holds the Phase B permissions). */
export async function syncEnabled(): Promise<boolean> {
  try {
    return (await prismEnabled()) && (await getSetting<unknown>(PRISM_SYNC_ENABLED_KEY)) === true;
  } catch {
    return false;
  }
}

/** The one GitHub account (organisation or user) whose installation this deployment trusts, lower-cased; "" = none chosen yet. */
export async function allowedAccountLogin(): Promise<string> {
  try {
    const v = await getSetting<unknown>(PRISM_ACCOUNT_KEY);
    return typeof v === "string" ? v.trim().toLowerCase() : "";
  } catch {
    return "";
  }
}

/** A GitHub login: 1-39 letters, digits and single hyphens, not starting or ending with one. */
export const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
