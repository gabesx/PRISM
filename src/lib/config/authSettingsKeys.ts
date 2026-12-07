/** The only configuration keys the Authentication & SSO page can change (see /api/settings/auth). */
export const AUTH_SETTINGS_KEYS = [
  "auth.password_enabled",
  "auth.google_enabled",
  "session.idle_minutes",
  "session.absolute_minutes",
  "auth.max_attempts",
  "auth.attempt_window_minutes",
  "auth.max_attempts_per_ip",
  "registration.mode",
] as const;
export type AuthSettingsKey = (typeof AUTH_SETTINGS_KEYS)[number];
