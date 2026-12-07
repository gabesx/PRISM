import { describe, expect, it } from "vitest";
import { resolveVisibleIds, targetIsVisibleToActor, visibilityLabel } from "@/lib/performance/visibility";
import { testCfg, testJiraUser, testRoster, testUser } from "@/lib/performance/test-fixtures";

// PRD §13.4 — "Visibility matrix: null scope (squad pool + all pool), empty
// scope, division-only, tribe-only, explicit-IDs, union".
//
// `null` means unrestricted; `[]` means sees nobody (team list empty, detail
// 404). Those two must never be conflated — that is the difference between a
// misconfigured actor seeing everything and seeing nothing.

const ALICE = testJiraUser({ id: 1, name: "Alice", role: "Engineer", tribe: "Platform" });
const BOB = testJiraUser({ id: 2, name: "Bob", role: "Engineer", tribe: "Growth" });
const CARA = testJiraUser({ id: 3, name: "Cara", role: "QA", tribe: "Platform" });
const DAN = testJiraUser({ id: 4, name: "Dan", role: "QA", tribe: "Growth" });
const USERS = [ALICE, BOB, CARA, DAN];

// Roster divisions: Alice/Bob Backend, Cara/Dan QA. Dan is deliberately left
// out of the roster in some cases to exercise the squad pool.
const ROSTER = testRoster({ 1: "Backend", 2: "Backend", 3: "QA", 4: "QA" });

const scopeOf = (ids: number[] | null) => (ids === null ? null : [...ids].sort((a, b) => a - b));

describe("resolveVisibleIds — §13.4 matrix", () => {
  describe("null scope", () => {
    it("full_access_pool=all → unrestricted", () => {
      const actor = testUser();
      const cfg = testCfg({ fullAccessPool: "all" });
      expect(resolveVisibleIds(actor, cfg, USERS, ROSTER)).toBeNull();
    });

    it("full_access_pool=squad → the roster members", () => {
      const actor = testUser();
      const cfg = testCfg({ fullAccessPool: "squad" });
      const roster = testRoster({ 1: "Backend", 3: "QA" }); // Bob/Dan not on roster
      expect(scopeOf(resolveVisibleIds(actor, cfg, USERS, roster))).toEqual([1, 3]);
    });

    // An empty roster is not a free pass: scope-less accounts see nobody unless an admin opts in
    // (performance.unrestricted_when_roster_empty); admin accounts keep seeing everyone.
    it("full_access_pool=squad with an empty roster → nobody for a scope-less non-admin, by default", () => {
      const actor = testUser();
      const cfg = testCfg({ fullAccessPool: "squad" });
      expect(resolveVisibleIds(actor, cfg, USERS, testRoster({}))).toEqual([]);
    });
  });

  describe("empty scope", () => {
    it("an explicitly empty list sees nobody — [] is not null", () => {
      const actor = testUser({ performanceJiraUserIdsScope: "[]" });
      const result = resolveVisibleIds(actor, testCfg(), USERS, ROSTER);
      expect(result).toEqual([]);
      expect(result).not.toBeNull();
    });

    it("a division scope matching no one sees nobody", () => {
      const actor = testUser({ performanceRolesScope: JSON.stringify(["Nonexistent"]) });
      expect(resolveVisibleIds(actor, testCfg(), USERS, ROSTER)).toEqual([]);
    });
  });

  describe("division-only scope", () => {
    it("matches on the roster division", () => {
      const actor = testUser({ performanceRolesScope: JSON.stringify(["Backend"]) });
      expect(scopeOf(resolveVisibleIds(actor, testCfg(), USERS, ROSTER))).toEqual([1, 2]);
    });

    it("is case-insensitive", () => {
      const actor = testUser({ performanceRolesScope: JSON.stringify(["backend"]) });
      expect(scopeOf(resolveVisibleIds(actor, testCfg(), USERS, ROSTER))).toEqual([1, 2]);
    });

    // §2.4 — roster division wins, the stored jira role is only a fallback.
    it("falls back to the stored jira role when the roster has no division", () => {
      const actor = testUser({ performanceRolesScope: JSON.stringify(["QA"]) });
      const noRoster = testRoster({});
      expect(scopeOf(resolveVisibleIds(actor, testCfg(), USERS, noRoster))).toEqual([3, 4]);
    });

    it("prefers the roster division over a conflicting stored role", () => {
      // Cara's jira role is QA, but the roster files her under Backend.
      const actor = testUser({ performanceRolesScope: JSON.stringify(["Backend"]) });
      const roster = testRoster({ 1: "Backend", 2: "Backend", 3: "Backend", 4: "QA" });
      expect(scopeOf(resolveVisibleIds(actor, testCfg(), USERS, roster))).toEqual([1, 2, 3]);
    });
  });

  describe("tribe-only scope", () => {
    it("matches on tribe, across divisions", () => {
      const actor = testUser({ performanceTribesScope: JSON.stringify(["Platform"]) });
      expect(scopeOf(resolveVisibleIds(actor, testCfg(), USERS, ROSTER))).toEqual([1, 3]);
    });

    it("is case-insensitive", () => {
      const actor = testUser({ performanceTribesScope: JSON.stringify(["growth"]) });
      expect(scopeOf(resolveVisibleIds(actor, testCfg(), USERS, ROSTER))).toEqual([2, 4]);
    });
  });

  describe("explicit-IDs scope", () => {
    it("returns exactly the listed ids", () => {
      const actor = testUser({ performanceJiraUserIdsScope: JSON.stringify([2, 4]) });
      expect(scopeOf(resolveVisibleIds(actor, testCfg(), USERS, ROSTER))).toEqual([2, 4]);
    });

    it("accepts string-encoded ids", () => {
      const actor = testUser({ performanceJiraUserIdsScope: JSON.stringify(["2", "4"]) });
      expect(scopeOf(resolveVisibleIds(actor, testCfg(), USERS, ROSTER))).toEqual([2, 4]);
    });

    // An id for someone who no longer exists must not widen the result.
    it("keeps unknown ids without pulling in anyone else", () => {
      const actor = testUser({ performanceJiraUserIdsScope: JSON.stringify([2, 999]) });
      expect(scopeOf(resolveVisibleIds(actor, testCfg(), USERS, ROSTER))).toEqual([2, 999]);
    });
  });

  describe("union across scopes", () => {
    it("ORs division, tribe, and explicit ids", () => {
      const actor = testUser({
        performanceRolesScope: JSON.stringify(["QA"]), // Cara, Dan
        performanceTribesScope: JSON.stringify(["Platform"]), // Alice, Cara
        performanceJiraUserIdsScope: JSON.stringify([2]), // Bob
      });
      expect(scopeOf(resolveVisibleIds(actor, testCfg(), USERS, ROSTER))).toEqual([1, 2, 3, 4]);
    });

    it("deduplicates people matched by more than one scope", () => {
      const actor = testUser({
        performanceRolesScope: JSON.stringify(["QA"]), // Cara, Dan
        performanceJiraUserIdsScope: JSON.stringify([3]), // Cara again
      });
      expect(scopeOf(resolveVisibleIds(actor, testCfg(), USERS, ROSTER))).toEqual([3, 4]);
    });

    // Any non-null scope opts out of the full-access pool entirely.
    it("ignores the squad pool once any scope is set", () => {
      const actor = testUser({ performanceJiraUserIdsScope: JSON.stringify([2]) });
      const cfg = testCfg({ fullAccessPool: "squad" });
      expect(scopeOf(resolveVisibleIds(actor, cfg, USERS, ROSTER))).toEqual([2]);
    });
  });

  describe("malformed scope values", () => {
    // Reversed from "reads as unset": a scope that is present but unreadable is a
    // misconfigured actor, and the header of this file is the rule — misconfigured
    // must mean seeing nothing, not everything. Missing (null) is still unrestricted.
    it("treats invalid JSON as a scope that matches nobody", () => {
      const actor = testUser({ performanceRolesScope: "not json" });
      expect(resolveVisibleIds(actor, testCfg({ fullAccessPool: "all" }), USERS, ROSTER)).toEqual([]);
    });

    it("treats a non-array JSON value as a scope that matches nobody", () => {
      const actor = testUser({ performanceRolesScope: JSON.stringify({ a: 1 }) });
      expect(resolveVisibleIds(actor, testCfg({ fullAccessPool: "all" }), USERS, ROSTER)).toEqual([]);
    });
  });
});

describe("visibilityLabel", () => {
  it("reports unrestricted when no scope is set", () => {
    expect(visibilityLabel(testUser())).toEqual({
      mode: "unrestricted",
      label: "Unrestricted (full-access pool)",
    });
  });

  it("names each configured scope", () => {
    const actor = testUser({
      performanceRolesScope: JSON.stringify(["QA"]),
      performanceTribesScope: JSON.stringify(["Platform"]),
      performanceJiraUserIdsScope: JSON.stringify([2, 3]),
    });
    const { mode, label } = visibilityLabel(actor);
    expect(mode).toBe("restricted");
    expect(label).toContain("divisions: QA");
    expect(label).toContain("tribes: Platform");
    expect(label).toContain("2 explicit user(s)");
  });

  it("says so plainly when a restricted actor sees nobody", () => {
    const actor = testUser({ performanceJiraUserIdsScope: "[]" });
    expect(visibilityLabel(actor)).toEqual({
      mode: "restricted",
      label: "Restricted (sees nobody)",
    });
  });
});

describe("targetIsVisibleToActor", () => {
  it("matches resolveVisibleIds for squad-pool and restricted actors", () => {
    const cfg = testCfg({ fullAccessPool: "squad" });
    const roster = testRoster({ 1: "Backend", 3: "QA" });
    const onRoster = (id: number) => roster.rosterJiraUserIds.includes(id);
    for (const user of USERS) {
      const ids = resolveVisibleIds(testUser(), cfg, USERS, roster);
      const expected = ids === null || ids.includes(user.id);
      expect(
        targetIsVisibleToActor(testUser(), cfg, user, {
          division: roster.divisionOf.get(user.id) ?? null,
          onRoster: onRoster(user.id),
          rosterMemberCount: roster.memberCount,
        })
      ).toBe(expected);
    }

    const restricted = testUser({ performanceJiraUserIdsScope: JSON.stringify([2]) });
    expect(
      targetIsVisibleToActor(restricted, cfg, BOB, {
        division: "Backend",
        onRoster: true,
        rosterMemberCount: 4,
      })
    ).toBe(true);
    expect(
      targetIsVisibleToActor(restricted, cfg, ALICE, {
        division: "Backend",
        onRoster: true,
        rosterMemberCount: 4,
      })
    ).toBe(false);
  });
});

describe("resolveVisibleIds — unreadable scope must not unlock access", () => {
  const cfg = testCfg({ fullAccessPool: "all" });
  // A scope column that holds something other than a JSON array is a misconfigured actor.
  // It must see nobody, never everybody ([] is "nobody"; only a missing scope is "unrestricted").
  it.each([
    ["not JSON", "{oops"],
    ["an empty string", ""],
    ["a JSON object", "{}"],
    ["a JSON string", "\"QA\""],
    ["a JSON number", "5"],
  ])("a roles scope that is %s sees nobody", (_label, raw) => {
    expect(resolveVisibleIds(testUser({ performanceRolesScope: raw }), cfg, USERS, ROSTER)).toEqual([]);
  });

  it.each([
    ["performanceTribesScope", "{oops"],
    ["performanceJiraUserIdsScope", "not json"],
  ] as const)("a malformed %s sees nobody", (field, raw) => {
    expect(resolveVisibleIds(testUser({ [field]: raw }), cfg, USERS, ROSTER)).toEqual([]);
  });

  it("a malformed scope does not widen a valid one: the readable part still applies, the rest adds nothing", () => {
    const actor = testUser({ performanceRolesScope: "garbage", performanceJiraUserIdsScope: "[2]" });
    expect(scopeOf(resolveVisibleIds(actor, cfg, USERS, ROSTER))).toEqual([2]);
  });

  it("targetIsVisibleToActor agrees: a malformed scope cannot open anyone", () => {
    const actor = testUser({ performanceRolesScope: "garbage" });
    expect(targetIsVisibleToActor(actor, cfg, ALICE, { division: "Backend", onRoster: true, rosterMemberCount: 4 })).toBe(false);
  });

  it("labels it as restricted, not unrestricted", () => {
    expect(visibilityLabel(testUser({ performanceRolesScope: "garbage" })).mode).toBe("restricted");
  });
});

describe("resolveVisibleIds — empty roster", () => {
  // POLICY (open decision): with no scope configured and the "squad" pool, an empty
  // roster means unrestricted so a fresh install is not locked out. See docs/security-exceptions.md.
  const squad = testCfg({ fullAccessPool: "squad" });

  it("never unlocks an actor who has an explicit scope", () => {
    const emptyRoster = testRoster({});
    expect(resolveVisibleIds(testUser({ performanceJiraUserIdsScope: "[1]" }), squad, USERS, emptyRoster)).toEqual([1]);
    expect(resolveVisibleIds(testUser({ performanceTribesScope: '["Platform"]' }), squad, USERS, emptyRoster)).toEqual([1, 3]);
    expect(resolveVisibleIds(testUser({ performanceJiraUserIdsScope: "[]" }), squad, USERS, emptyRoster)).toEqual([]);
  });

  it("applies to an actor with no scope only, and stops the moment one roster member exists", () => {
    const optIn = testCfg({ fullAccessPool: "squad", unrestrictedWhenRosterEmpty: true });
    expect(resolveVisibleIds(testUser(), optIn, USERS, testRoster({}))).toBeNull();
    expect(scopeOf(resolveVisibleIds(testUser(), optIn, USERS, testRoster({ 2: "Backend" })))).toEqual([2]); // the opt-in never widens a real roster
  });

  it("an admin with no stored scope is organisation-wide even with a real roster and the squad pool", () => {
    const withRoster = testRoster({ 2: "Backend" });
    expect(resolveVisibleIds(testUser({ role: "admin" }), testCfg({ fullAccessPool: "squad" }), USERS, withRoster)).toBeNull();
    expect(resolveVisibleIds(testUser({ role: "admin" }), testCfg({ fullAccessPool: "all" }), USERS, withRoster)).toBeNull();
  });

  it("managers and supervisors with no stored scope still get the roster pool", () => {
    const withRoster = testRoster({ 2: "Backend" });
    for (const role of ["manager", "supervisor", "user"]) {
      expect(scopeOf(resolveVisibleIds(testUser({ role }), testCfg({ fullAccessPool: "squad" }), USERS, withRoster)), role).toEqual([2]);
    }
  });

  it("an admin with ANY stored scope stays restricted: set, empty and malformed values are honoured", () => {
    const squad = testCfg({ fullAccessPool: "squad" });
    const withRoster = testRoster({ 2: "Backend" });
    expect(scopeOf(resolveVisibleIds(testUser({ role: "admin", performanceJiraUserIdsScope: "[3]" }), squad, USERS, withRoster))).toEqual([3]);
    expect(resolveVisibleIds(testUser({ role: "admin", performanceJiraUserIdsScope: "[]" }), squad, USERS, withRoster)).toEqual([]);
    expect(resolveVisibleIds(testUser({ role: "admin", performanceTribesScope: "[]" }), squad, USERS, withRoster)).toEqual([]);
    expect(resolveVisibleIds(testUser({ role: "admin", performanceRolesScope: "not json" }), squad, USERS, withRoster)).toEqual([]);
  });

  it("the person-page path agrees: an unscoped admin sees a person who is not on the roster; a scoped admin does not", () => {
    const squad = testCfg({ fullAccessPool: "squad" });
    const off = { division: null, onRoster: false, rosterMemberCount: 5 };
    expect(targetIsVisibleToActor(testUser({ role: "admin" }), squad, ALICE, off)).toBe(true);
    expect(targetIsVisibleToActor(testUser({ role: "manager" }), squad, ALICE, off)).toBe(false);
    expect(targetIsVisibleToActor(testUser({ role: "admin", performanceJiraUserIdsScope: "[]" }), squad, ALICE, off)).toBe(false);
  });
});

describe("the four scope states, side by side", () => {
  const cfgAll = testCfg({ fullAccessPool: "all" });
  const cfgSquad = testCfg({ fullAccessPool: "squad" });
  const ROSTERED = testRoster({ 1: "Backend", 3: "QA" });

  it.each([
    ["unset (NULL)", { performanceRolesScope: null, performanceTribesScope: null, performanceJiraUserIdsScope: null }, "the pool decides"],
    ["empty ([])", { performanceJiraUserIdsScope: "[]" }, "nobody"],
    ["malformed", { performanceJiraUserIdsScope: "{" }, "nobody"],
    ["a list", { performanceJiraUserIdsScope: "[2]" }, "that list"],
  ])("%s → %s", (_label, scope, expected) => {
    const actor = testUser(scope);
    const squadResult = resolveVisibleIds(actor, cfgSquad, USERS, ROSTERED);
    const allResult = resolveVisibleIds(actor, cfgAll, USERS, ROSTERED);
    if (expected === "the pool decides") {
      expect(allResult).toBeNull(); // pool "all": the explicit way to give everyone everything
      expect(scopeOf(squadResult)).toEqual([1, 3]); // pool "squad": the roster
    } else if (expected === "nobody") {
      expect(squadResult).toEqual([]);
      expect(allResult).toEqual([]); // the pool never widens a configured (or corrupt) scope
    } else {
      expect(squadResult).toEqual([2]);
      expect(allResult).toEqual([2]);
    }
  });
});

describe("every case where a scope-less account is unrestricted", () => {
  const squad = testCfg({ fullAccessPool: "squad" });
  const none = testUser();

  it("1. the pool is explicitly 'all'", () => {
    expect(resolveVisibleIds(none, testCfg({ fullAccessPool: "all" }), USERS, testRoster({ 1: "Backend" }))).toBeNull();
  });

  it("2. the squad pool, no roster members at all, and an admin's explicit opt-in", () => {
    const optIn = testCfg({ fullAccessPool: "squad", unrestrictedWhenRosterEmpty: true });
    expect(resolveVisibleIds(none, optIn, USERS, testRoster({}))).toBeNull();
    expect(targetIsVisibleToActor(none, optIn, ALICE, { division: null, onRoster: false, rosterMemberCount: 0 })).toBe(true); // person-page shell agrees
  });

  it("3. an account with the admin role (existing admin access), whatever the setting", () => {
    expect(resolveVisibleIds(testUser({ role: "admin" }), squad, USERS, testRoster({}))).toBeNull();
    expect(targetIsVisibleToActor(testUser({ role: "admin" }), squad, ALICE, { division: null, onRoster: false, rosterMemberCount: 0 })).toBe(true);
  });

  it("without the opt-in, no roster members means nobody, for the list path and the person-page path alike", () => {
    expect(resolveVisibleIds(none, squad, USERS, testRoster({}))).toEqual([]);
    expect(targetIsVisibleToActor(none, squad, ALICE, { division: null, onRoster: false, rosterMemberCount: 0 })).toBe(false);
  });

  it("the opt-in does nothing once a roster exists, does not rescue an unmatched roster, and never touches scoped accounts", () => {
    const optIn = testCfg({ fullAccessPool: "squad", unrestrictedWhenRosterEmpty: true });
    expect(resolveVisibleIds(none, optIn, USERS, testRoster({}, { memberCount: 3 }))).toEqual([]); // members, none matched: still nobody
    for (const scope of [{ performanceJiraUserIdsScope: "[]" }, { performanceRolesScope: "garbage" }]) {
      expect(resolveVisibleIds(testUser(scope), optIn, USERS, testRoster({})), JSON.stringify(scope)).toEqual([]);
    }
  });

  it("is NOT unrestricted when the roster has members but none matched a Jira user: nobody", () => {
    // roster rows exist (memberCount 3) but none linked to a Jira user (no ids). This used to be unrestricted.
    const unmatched = testRoster({}, { memberCount: 3 });
    expect(resolveVisibleIds(none, squad, USERS, unmatched)).toEqual([]);
  });

  it("the full-dimension path and the single-target path always agree", () => {
    for (const cfg of [squad, testCfg({ fullAccessPool: "squad", unrestrictedWhenRosterEmpty: true })]) for (const actor of [none, testUser({ role: "admin" })]) for (const memberCount of [0, 3]) {
      for (const matched of [[], [1]]) {
        if (memberCount === 0 && matched.length > 0) continue; // a matched member implies a member
        const rosterIds = matched;
        const roster = testRoster(Object.fromEntries(rosterIds.map((id) => [id, "Backend"])), { memberCount });
        const full = resolveVisibleIds(actor, cfg, USERS, roster);
        for (const target of USERS) {
          const viaFull = full === null || full.includes(target.id);
          const viaTarget = targetIsVisibleToActor(actor, cfg, target, {
            division: roster.divisionOf.get(target.id) ?? null,
            onRoster: rosterIds.includes(target.id),
            rosterMemberCount: memberCount,
          });
          expect(viaTarget, `optIn=${cfg.unrestrictedWhenRosterEmpty} role=${actor.role} members=${memberCount} matched=${rosterIds} target=${target.id}`).toBe(viaFull);
        }
      }
    }
  });

  it("never applies to an account that has any scope, including an empty or corrupt one", () => {
    for (const scope of [{ performanceJiraUserIdsScope: "[]" }, { performanceRolesScope: "garbage" }, { performanceTribesScope: '["Platform"]' }]) {
      expect(resolveVisibleIds(testUser(scope), squad, USERS, testRoster({})), JSON.stringify(scope)).not.toBeNull();
    }
  });
});

