import { HIDDEN_FEATURES_SETTING_KEY, sanitizeHidden } from "@/lib/features";
import { prismEnabled } from "@/lib/prism/flags";
import { getSetting } from "@/lib/settings";

/**
 * The feature ids hidden from the menus and the pages for everyone but administrators: the ones an administrator hid in Settings, plus the PRISM
 * pages while PRISM is switched off.
 */
export async function hiddenFeatureIds(): Promise<string[]> {
  const [hiddenRaw, prismOn] = await Promise.all([getSetting(HIDDEN_FEATURES_SETTING_KEY), prismEnabled()]);
  return [...new Set([
    ...sanitizeHidden(hiddenRaw),
    ...(prismOn ? [] : ["prism-home"]), // prism-settings stays: it is where an administrator switches PRISM on
  ])];
}
