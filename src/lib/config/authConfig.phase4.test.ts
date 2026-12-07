import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";

// Exercises settings that are not writable yet by mocking the phase constant for this file only. There is no
// parameter on updateAuthConfig that could do this at run time.
vi.mock("./authPhase", () => ({ ENFORCED_PHASE: 4.1 }));
const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const { updateAuthConfig } = await import("./authConfig");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");

beforeEach(() => {
  db.reset();
  invalidateSettingsSnapshot();
  db.on("setting.findMany", []);
  db.on("setting.upsert", {});
  db.on("auditLog.create", {});
});

describe("updateAuthConfig once a later phase has shipped", () => {
  it("insists on confirmation for a sensitive change, and writes nothing without it", async () => {
    const unconfirmed = await updateAuthConfig({ actorId: 1, patch: { "session.idle_minutes": 30 } });
    expect(unconfirmed).toMatchObject({ ok: false, status: 403 });
    expect(db.callKeys()).not.toContain("$transaction");
    const confirmed = await updateAuthConfig({ actorId: 1, patch: { "session.idle_minutes": 30 }, confirmed: true });
    expect(confirmed).toEqual({ ok: true, changed: ["session.idle_minutes"] });
    const audit = (db.calls.find((c) => c.key === "auditLog.create")!.args[0] as { data: Record<string, unknown> }).data;
    expect(audit.action).toBe("auth.session_policy_changed");
    expect(JSON.parse(audit.afterState as string)).toEqual({ "session.idle_minutes": 30 }); // a number under a "session" key is not redacted
  });

  it("step 4a unlocks session limits and attempt limits only: no Google, password-method, domain or registration setting", async () => {
    for (const key of ["auth.google_enabled", "auth.google.client_id", "auth.password_enabled", "auth.allowed_domains", "auth.default_role", "registration.mode", "legal.require_terms_acceptance"]) {
      const res = await updateAuthConfig({ actorId: 1, patch: { [key]: key.includes("enabled") ? true : "x" }, confirmed: true });
      expect(res, key).toMatchObject({ ok: false, status: 422 });
    }
    expect(db.callKeys()).not.toContain("$transaction");
    for (const patch of [{ "session.idle_minutes": 30 }, { "session.absolute_minutes": 480 }, { "auth.max_attempts": 4 }, { "auth.max_attempts_per_ip": 30 }, { "auth.attempt_window_minutes": 10 }]) {
      expect(await updateAuthConfig({ actorId: 1, patch, confirmed: true }), JSON.stringify(patch)).toMatchObject({ ok: true });
    }
  });

  it("still cannot write secrets or the verification proof, in any phase", async () => {
    for (const key of ["auth.google.client_secret", "auth.google.verified_at", "session.legacy_until"]) {
      const res = await updateAuthConfig({ actorId: 1, patch: { [key]: "x" }, confirmed: true });
      expect(res.ok, key).toBe(false);
    }
    expect(db.callKeys()).not.toContain("$transaction");
  });

  it("applies the validators to newly writable settings (brute-force bounds)", async () => {
    const res = await updateAuthConfig({ actorId: 1, patch: { "auth.max_attempts": 0 }, confirmed: true });
    expect(res).toMatchObject({ ok: false, status: 422 });
  });
});
