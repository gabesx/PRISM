import { describe, expect, it } from "vitest";
import { TtlCache } from "./cache";

describe("TtlCache", () => {
  it("serves a value until its time is up and drops the least recently used beyond `max`", () => {
    let t = 0;
    const c = new TtlCache<number>({ ttlMs: 10, max: 2, now: () => t });
    c.set("a", 1);
    c.set("b", 2);
    expect(c.get("a")).toBe(1); // now b is the oldest
    c.set("c", 3);
    expect([c.get("a"), c.get("b"), c.get("c")]).toEqual([1, undefined, 3]);
    t = 10;
    expect(c.get("a")).toBeUndefined();
  });
  it("keeps the total size within maxBytes, counting replaced and expired values only once", () => {
    let t = 0;
    const c = new TtlCache<string>({ ttlMs: 10, max: 100, maxBytes: 10, sizeOf: (v) => v.length, now: () => t });
    c.set("a", "xxxx");
    c.set("a", "xxxx"); // replaced, still 4
    c.set("b", "xxxx");
    expect(c.size).toBe(2);
    c.set("c", "xxxx"); // 12 > 10: a goes
    expect([c.get("a"), c.get("b"), c.get("c")]).toEqual([undefined, "xxxx", "xxxx"]);
    t = 10;
    expect(c.get("b")).toBeUndefined();
    expect(c.get("c")).toBeUndefined();
    c.set("d", "x".repeat(10)); // the expired ones gave their room back
    expect(c.get("d")).toHaveLength(10);
  });
  it("does not keep a value larger than the whole budget, nor the older value it replaces", () => {
    const c = new TtlCache<string>({ ttlMs: 10, max: 100, maxBytes: 5, sizeOf: (v) => v.length, now: () => 0 });
    c.set("other", "xx");
    c.set("a", "xx");
    c.set("a", "xxxxxx");
    expect(c.get("a")).toBeUndefined();
    expect(c.get("other")).toBe("xx");
  });
  it("deleteWhere forgets exactly the keys with that prefix, and their size", () => {
    const c = new TtlCache<string>({ ttlMs: 10, max: 100, maxBytes: 6, sizeOf: (v) => v.length, now: () => 0 });
    c.set("7:/a", "xx");
    c.set("7:/b", "xx");
    c.set("77:/a", "xx");
    c.deleteWhere("7:");
    expect([c.get("7:/a"), c.get("7:/b"), c.get("77:/a")]).toEqual([undefined, undefined, "xx"]);
    c.set("8:/a", "xxxx");
    expect(c.get("77:/a")).toBe("xx");
  });
});
