import { describe, expect, it } from "vitest";
import { DEFAULT_NEGATIVE_RESOLUTIONS, EXEC_DONE_KEY, EXEC_NEGATIVE_KEY, executionSemanticsAudit, readExecutionSemantics, validateExecutionSettings } from "./semantics";
import { SETTING_DEFAULTS } from "@/lib/settings";

describe("execution semantics settings", () => {
  it("are registered and OFF / default-negative out of the box", () => {
    expect(SETTING_DEFAULTS[EXEC_DONE_KEY]).toBe(false);
    expect(SETTING_DEFAULTS[EXEC_NEGATIVE_KEY]).toEqual(DEFAULT_NEGATIVE_RESOLUTIONS);
    expect(DEFAULT_NEGATIVE_RESOLUTIONS).toContain("Issue Still Found");
  });
  it("validation: only a real boolean and a bounded list of clean names are accepted; unrelated keys are ignored", () => {
    expect(validateExecutionSettings({})).toBeNull();
    expect(validateExecutionSettings({ "jira.url": "x" })).toBeNull();
    expect(validateExecutionSettings({ [EXEC_DONE_KEY]: true })).toBeNull();
    expect(validateExecutionSettings({ [EXEC_DONE_KEY]: false, [EXEC_NEGATIVE_KEY]: ["Issue Still Found", "Failed"] })).toBeNull();
    for (const bad of ["true", 1, null, "on"]) expect(validateExecutionSettings({ [EXEC_DONE_KEY]: bad }), String(bad)).toMatch(/must be true or false/);
    for (const bad of ["Issue Still Found", null, {}, 5]) expect(validateExecutionSettings({ [EXEC_NEGATIVE_KEY]: bad }), String(bad)).toMatch(/list of at most 20/);
    expect(validateExecutionSettings({ [EXEC_NEGATIVE_KEY]: Array.from({ length: 21 }, (_, i) => `r${i}`) })).toMatch(/at most 20/);
    for (const bad of [[""], ["  "], [3], ["x".repeat(101)], ["<script>"], ["a\u0000b"]]) expect(validateExecutionSettings({ [EXEC_NEGATIVE_KEY]: bad }), JSON.stringify(bad)).toMatch(/entries must be/);
  });
  it("reading is safe: only an explicit true turns the rule on; a malformed list falls back to the default", () => {
    expect(readExecutionSemantics(true, ["A"])).toEqual({ doneCountsAsExecuted: true, negatives: ["A"] });
    for (const off of [false, undefined, null, "true", 1, "yes"]) expect(readExecutionSemantics(off, ["A"]).doneCountsAsExecuted, String(off)).toBe(false);
    for (const bad of [undefined, null, "x", [1], [{}]]) expect(readExecutionSemantics(true, bad).negatives).toEqual(DEFAULT_NEGATIVE_RESOLUTIONS);
    expect(readExecutionSemantics(true, []).negatives).toEqual([]);
  });
  it("audit records values before and after for changed execution-semantics keys only", () => {
    expect(executionSemanticsAudit({ [EXEC_DONE_KEY]: false }, { [EXEC_DONE_KEY]: true })).toEqual({ [EXEC_DONE_KEY]: { before: false, after: true } });
    expect(executionSemanticsAudit({ [EXEC_DONE_KEY]: true }, { [EXEC_DONE_KEY]: true })).toEqual({});
    expect(executionSemanticsAudit({}, { [EXEC_NEGATIVE_KEY]: ["A"] })).toEqual({ [EXEC_NEGATIVE_KEY]: { before: null, after: ["A"] } });
    expect(executionSemanticsAudit({ [EXEC_DONE_KEY]: false }, {})).toEqual({});
  });
});
