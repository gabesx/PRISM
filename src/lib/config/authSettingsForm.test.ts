import { describe, expect, it } from "vitest";
import { changedValues, describeChanges, isDirty, validateValues, type AuthSettingsValues } from "./authSettingsForm";

const base: AuthSettingsValues = {
  "auth.password_enabled": true,
  "auth.google_enabled": false,
  "session.idle_minutes": 0,
  "session.absolute_minutes": 10080,
  "auth.max_attempts": 5,
  "auth.attempt_window_minutes": 15,
  "auth.max_attempts_per_ip": 20,
  "registration.mode": "disabled",
};

describe("authSettingsForm", () => {
  it("accepts the defaults", () => {
    expect(validateValues(base)).toEqual({});
  });

  it("bounds each number the way the server does, allowing 0 only for the idle timeout", () => {
    expect(validateValues({ ...base, "session.idle_minutes": 3 })["session.idle_minutes"]).toBeDefined();
    expect(validateValues({ ...base, "session.idle_minutes": 30 })["session.idle_minutes"]).toBeUndefined();
    expect(validateValues({ ...base, "session.absolute_minutes": 0 })["session.absolute_minutes"]).toBeDefined();
    expect(validateValues({ ...base, "auth.max_attempts": 2 })["auth.max_attempts"]).toBeDefined();
    expect(validateValues({ ...base, "auth.max_attempts": 11 })["auth.max_attempts"]).toBeDefined();
    expect(validateValues({ ...base, "auth.max_attempts_per_ip": 5.5 })["auth.max_attempts_per_ip"]).toBeDefined();
  });

  it("will not switch every sign-in method off", () => {
    expect(validateValues({ ...base, "auth.password_enabled": false })["auth.password_enabled"]).toMatch(/At least one/);
    expect(validateValues({ ...base, "auth.password_enabled": false, "auth.google_enabled": true })).toEqual({});
  });

  it("sends only what changed", () => {
    expect(changedValues(base, base)).toEqual({});
    expect(isDirty(base, base)).toBe(false);
    expect(changedValues({ ...base, "auth.max_attempts": 6 }, base)).toEqual({ "auth.max_attempts": 6 });
  });

  it("describes sensitive changes in plain words", () => {
    expect(describeChanges({ "auth.password_enabled": false }).join(" ")).toMatch(/only be able to sign in with Google/);
    expect(describeChanges({ "auth.google_enabled": true }).join(" ")).toMatch(/switched on/);
    expect(describeChanges({ "session.idle_minutes": 60 })).toEqual(["Idle timeout (minutes) will change to 60."]);
  });
});
