/**
 * Rolling the application back to a build from before server-side sessions is a decision, not a routine step. This turns the
 * facts about the installation into what the operator is accepting. Pure, so it is tested; scripts/performance/
 * check-rollback-floor.ts gathers the facts and prints this.
 *
 * Two separate boundaries:
 *  - the FLOOR (the migration that made users.password_hash nullable): an older build throws on an account with no password
 *    hash. A violation blocks the rollback outright.
 *  - the SESSION boundary (this feature): an older build does not read user_sessions, so it no longer enforces per-session
 *    revocation or the idle timeout. It still enforces sessionVersion, account status and the cookie's own expiry.
 */
export type RollbackFacts = {
  /** Accounts with no password hash (SSO-only or pending): the older build cannot handle them. */
  passwordlessAccounts: number;
  /** The configured idle timeout in minutes (0 = none). */
  idleMinutes: number;
  /** Sessions ended by logout/admin action whose cookie has not expired: an older build would accept them again. */
  revokedButUnexpiredSessions: number;
  /** Sessions currently valid. */
  liveSessions: number;
  /** Linked Google accounts. A build from before Google sign-in ignores them: those people sign in with their password again. */
  googleIdentities?: number;
  /** Email/password sign-in is switched off in settings. A build from before it existed has no such switch and offers it again. */
  passwordSignInOff?: boolean;
};

export type RollbackAssessment = {
  /** True when rolling back is possible at all (no passwordless accounts). */
  floorOk: boolean;
  /** True when the operator is giving up protections and must say so explicitly. */
  requiresDecision: boolean;
  /** What would stop being enforced, in plain words. */
  consequences: string[];
  /** What to do to contain it. */
  actions: string[];
};

export function assessRollback(facts: RollbackFacts): RollbackAssessment {
  const consequences: string[] = [];
  const actions: string[] = [];
  if (facts.revokedButUnexpiredSessions > 0) {
    consequences.push(`${facts.revokedButUnexpiredSessions} session(s) that were signed out or revoked have cookies that have not expired; an older build would accept them again.`);
    actions.push("Bump every user's session_version before the older build starts (everyone signs in again): UPDATE users SET session_version = session_version + 1;");
  }
  if (facts.idleMinutes > 0) {
    consequences.push(`The idle timeout (${facts.idleMinutes} minutes) will not be enforced; sessions will last until their cookie expires.`);
    actions.push("Tell users; if that is not acceptable, bump session_version as above so sessions do not outlive the incident.");
  }
  if ((facts.googleIdentities ?? 0) > 0) {
    consequences.push(`${facts.googleIdentities} linked Google account(s) will stop working: an older build has no Google sign-in, so those people sign in with their password.`);
    actions.push("Tell them. Nothing is deleted: linked accounts work again when you roll forward.");
  }
  if (facts.passwordSignInOff) {
    consequences.push("Email/password sign-in is switched off here, but an older build does not know that setting and will offer it again.");
    actions.push("Decide whether that is acceptable while the older build runs; the switch is honoured again when you roll forward.");
  }
  consequences.push("Per-session revocation will not be enforced: logout will only clear the browser's cookie, and a copied cookie stays valid until it expires.");
  if (facts.liveSessions > 0) actions.push(`${facts.liveSessions} live session(s) will continue under the older build.`);
  actions.push("Record who decided, why, and when the roll-forward is planned.");
  return { floorOk: facts.passwordlessAccounts === 0, requiresDecision: true, consequences, actions };
}
