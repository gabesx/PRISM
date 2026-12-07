/** The only settings /api/settings/config reads or writes: the GitHub Docs (PRISM GitHub App) credentials. */
export const GENERAL_SETTING_KEYS = ["prism.docs.client_id", "prism.docs.user_link_enabled", "prism.docs.client_secret"] as const;

/** What the generic settings API exposes (the secret is write-only, so it is never returned). */
export function readableSettingKeys(_isAdmin: boolean): string[] {
  return GENERAL_SETTING_KEYS.filter((k) => k !== "prism.docs.client_secret");
}
