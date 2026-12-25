import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));
const { AREA_ACTIONS, describeActivity } = await import("./activity");
const { SECURITY_ACTIONS } = await import("@/lib/audit/security");
const { SETTING_DEFAULTS } = await import("@/lib/settings");

const row = (action: string, over: Partial<Record<"beforeState" | "afterState" | "details", object>> = {}, user: { name: string } | null = { name: "Ann" }) => ({
  id: 1, createdAt: new Date("2026-12-01T00:00:00Z"), action, resourceId: "7", user,
  beforeState: over.beforeState ? JSON.stringify(over.beforeState) : null, afterState: over.afterState ? JSON.stringify(over.afterState) : null, details: over.details ? JSON.stringify(over.details) : null,
});

describe("activity log entries", () => {
  it("names the settings that changed and never shows a value", () => {
    const i = describeActivity(row("prism.config_changed", { beforeState: { "prism.github.account_login": "old-org" }, afterState: { "prism.github.account_login": "new-org", "prism.sync_enabled": true, "private key": "changed" } }));
    expect(i.subject).toBe("trusted GitHub account, synchronisation on or off, private key");
    expect(JSON.stringify(i)).not.toMatch(/old-org|new-org/);
  });
  it("has words for every setting a person can change", () => {
    for (const key of Object.keys(SETTING_DEFAULTS)) if (!/secret|private_key/.test(key)) expect(describeActivity(row("prism.config_changed", { afterState: { [key]: 1 } })).subject, key).not.toBe(key);
  });
  it("links a pull request, and passes on nothing but its name from the details", () => {
    const i = describeActivity(row("prism.note_created", { details: { repository: "o/r", number: 3, reply: true, body: "do not show", path: "secret.ts" } }));
    expect(i).toMatchObject({ actor: "Ann", what: "replied to a comment on", subject: "o/r#3", href: "/prism/pull-requests/7" });
    expect(JSON.stringify(i)).not.toMatch(/do not show|secret\.ts/);
  });
  it("names the person who was set, and copes with one who is gone and with a damaged row", () => {
    const set = row("prism.executor_set", { afterState: { executorPersonId: 4 }, details: { repository: "o/r", number: 3 } });
    expect(describeActivity(set, new Map([[4, "Bo"]])).what).toBe("set Bo as the person who did");
    expect(describeActivity(set).what).toBe("set the person who did");
    expect(describeActivity({ ...set, details: "{broken", afterState: "[]" }, new Map())).toMatchObject({ subject: null });
  });
  it("says PRISM when nobody did it", () => expect(describeActivity(row("prism.repository_removed", { details: { repository: "o/r" } }, null))).toMatchObject({ actor: null, subject: "o/r", href: null }));
  it("covers every audited PRISM action PRISM still writes, each in one area and with its own words", () => {
    const listed = Object.values(AREA_ACTIONS).flat();
    expect(new Set(listed).size).toBe(listed.length);
    const retired = ["prism.grant_added", "prism.grant_level_changed", "prism.grant_revoked", "prism.capability_changed"]; // per-person grants no longer exist
    expect([...listed, ...retired].sort()).toEqual(SECURITY_ACTIONS.filter((a) => a.startsWith("prism.")).sort());
    for (const a of listed) expect(describeActivity(row(a)).what, a).not.toBe("made a change");
  });
});
