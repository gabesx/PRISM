import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const { accountOptions } = await import("./ExecutorUsersSettings");

const accounts = [{ id: 1, name: "Ana", email: "ana@x.test" }, { id: 2, name: "Bo", email: "bo@x.test" }];
const person = (userId: number | null) => ({ id: 9, name: "Qya", userId, userName: userId ? "Old Account" : null, inUse: 0 });

describe("accountOptions", () => {
  it("offers the free accounts and the person's own, not one linked to somebody else", () => {
    expect(accountOptions(person(1), accounts, new Set([1, 2])).map((o) => o.id)).toEqual([1]);
    expect(accountOptions(person(null), accounts, new Set([2])).map((o) => o.id)).toEqual([1]);
  });
  it("keeps a linked account that is not in the list, so the menu does not say Not linked", () => {
    expect(accountOptions(person(77), accounts, new Set([77]))[0]).toEqual({ id: 77, label: "Old Account (not in the active accounts)" });
  });
});
