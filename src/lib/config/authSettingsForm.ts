import { AUTH_SETTINGS_KEYS, type AuthSettingsKey } from "@/lib/config/authSettingsKeys";

/** The Authentication & SSO form's values: the allow-listed configuration keys, as the API returns them. */
export type AuthSettingsValues = {
  "auth.password_enabled": boolean;
  "auth.google_enabled": boolean;
  "session.idle_minutes": number;
  "session.absolute_minutes": number;
  "auth.max_attempts": number;
  "auth.attempt_window_minutes": number;
  "auth.max_attempts_per_ip": number;
  "registration.mode": "disabled" | "invitation" | "approval";
};

export type NumberField = { key: Exclude<AuthSettingsKey, "auth.password_enabled" | "auth.google_enabled" | "registration.mode">; label: string; hint: string; min: number; max: number; allowZero?: boolean };

export const NUMBER_FIELDS: NumberField[] = [
  { key: "session.idle_minutes", label: "Idle timeout (minutes)", hint: "Sign out after this long without activity. 0 means no idle limit.", min: 5, max: 10080, allowZero: true },
  { key: "session.absolute_minutes", label: "Session lifetime (minutes)", hint: "The longest a sign-in lasts, however active. 10080 is 7 days.", min: 30, max: 43200 },
  { key: "auth.max_attempts", label: "Failed attempts per account", hint: "Wrong passwords before that account is paused for the window below.", min: 3, max: 10 },
  { key: "auth.attempt_window_minutes", label: "Lockout window (minutes)", hint: "How long the failed-attempt counts are kept.", min: 5, max: 60 },
  { key: "auth.max_attempts_per_ip", label: "Failed attempts per address", hint: "Wrong passwords from one network address before it is paused.", min: 10, max: 100 },
];

export type DraftErrors = Partial<Record<AuthSettingsKey, string>>;

export function validateValues(v: AuthSettingsValues): DraftErrors {
  const errors: DraftErrors = {};
  for (const f of NUMBER_FIELDS) {
    const n = v[f.key];
    if (!Number.isInteger(n) || !((f.allowZero && n === 0) || (n >= f.min && n <= f.max))) {
      errors[f.key] = `${f.label}: a whole number from ${f.min} to ${f.max}${f.allowZero ? " (or 0)" : ""}.`;
    }
  }
  if (!v["auth.password_enabled"] && !v["auth.google_enabled"]) errors["auth.password_enabled"] = "At least one sign-in method must stay on.";
  return errors;
}

/** What differs from the saved values: the exact patch to send. */
export function changedValues(draft: AuthSettingsValues, saved: AuthSettingsValues): Partial<AuthSettingsValues> {
  const out: Record<string, unknown> = {};
  for (const k of AUTH_SETTINGS_KEYS) if (draft[k] !== saved[k]) out[k] = draft[k];
  return out as Partial<AuthSettingsValues>;
}

export const isDirty = (draft: AuthSettingsValues, saved: AuthSettingsValues) => Object.keys(changedValues(draft, saved)).length > 0;

/** Plain-language lines for the confirmation dialog: what this save will actually do. */
export function describeChanges(patch: Partial<AuthSettingsValues>): string[] {
  const lines: string[] = [];
  if (patch["auth.password_enabled"] === false) lines.push("Email and password sign-in will be switched off. People will only be able to sign in with Google.");
  if (patch["auth.password_enabled"] === true) lines.push("Email and password sign-in will be switched on.");
  if (patch["auth.google_enabled"] === true) lines.push("Google sign-in will be switched on for everyone whose account is connected to Google.");
  if (patch["auth.google_enabled"] === false) lines.push("Google sign-in will be switched off. Existing sessions stay signed in.");
  if (patch["registration.mode"] === "approval") lines.push("New people who sign in with Google from an allowed domain will be added as pending requests. They get no access until an administrator approves them.");
  if (patch["registration.mode"] === "invitation") lines.push("Registration will be by invitation only: an administrator creates each account.");
  if (patch["registration.mode"] === "disabled") lines.push("Registration will be switched off. Nobody new can request access; existing pending requests can still be decided.");
  for (const f of NUMBER_FIELDS) if (patch[f.key] !== undefined) lines.push(`${f.label} will change to ${patch[f.key]}.`);
  return lines;
}
