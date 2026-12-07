/**
 * The one way an account's email is normalised, for everything that must agree about "which account": the sign-in lookup,
 * the per-account throttle key, and the user-management screens that create and edit emails. If these ever differ, a
 * single account has two identities: its failures are counted under one, and an attacker uses the other.
 */
export function normalizeEmail(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}
