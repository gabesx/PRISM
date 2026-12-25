import { describe, expect, it } from "vitest";
import { executorName } from "./executorName";

describe("executorName", () => {
  it("shows the linked account's name, else the free-text name", () => {
    expect(executorName({ name: "typed", user: { name: "Emile" } })).toBe("Emile");
    expect(executorName({ name: "typed", user: null })).toBe("typed");
  });
});
