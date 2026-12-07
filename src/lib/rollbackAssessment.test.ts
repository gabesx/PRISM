import { describe, expect, it } from "vitest";
import { assessRollback } from "./rollbackAssessment";

const facts = { passwordlessAccounts: 0, idleMinutes: 0, revokedButUnexpiredSessions: 0, liveSessions: 0 };

describe("assessRollback", () => {
  it("is always a decision: older builds never enforce per-session revocation", () => {
    const a = assessRollback(facts);
    expect(a.requiresDecision).toBe(true);
    expect(a.floorOk).toBe(true);
    expect(a.consequences.join(" ")).toMatch(/per-session revocation/i);
    expect(a.actions.join(" ")).toMatch(/who decided/i);
  });

  it("the nullable-password floor still blocks a rollback outright", () => {
    expect(assessRollback({ ...facts, passwordlessAccounts: 2 }).floorOk).toBe(false);
  });

  it("revoked sessions whose cookies have not expired would come back to life: it says so and gives the containing step", () => {
    const a = assessRollback({ ...facts, revokedButUnexpiredSessions: 4 });
    expect(a.consequences.join(" ")).toMatch(/4 session\(s\).*accept them again/);
    expect(a.actions.join(" ")).toMatch(/session_version = session_version \+ 1/);
  });

  it("a configured idle timeout is reported as no longer enforced", () => {
    expect(assessRollback({ ...facts, idleMinutes: 30 }).consequences.join(" ")).toMatch(/idle timeout \(30 minutes\) will not be enforced/);
  });

  it("live sessions are reported", () => {
    expect(assessRollback({ ...facts, liveSessions: 9 }).actions.join(" ")).toMatch(/9 live session/);
  });

  it("says linked Google accounts and a switched-off password method will not be honoured by an older build", () => {
    const a = assessRollback({ passwordlessAccounts: 0, idleMinutes: 0, revokedButUnexpiredSessions: 0, liveSessions: 0, googleIdentities: 3, passwordSignInOff: true });
    expect(a.floorOk).toBe(true);
    expect(a.consequences.join(" ")).toMatch(/3 linked Google account/);
    expect(a.consequences.join(" ")).toMatch(/switched off here/);
    const none = assessRollback({ passwordlessAccounts: 0, idleMinutes: 0, revokedButUnexpiredSessions: 0, liveSessions: 0 });
    expect(none.consequences.join(" ")).not.toMatch(/Google/);
  });
});
