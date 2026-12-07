import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ value: undefined as unknown, fail: false }));
vi.mock("@/lib/settings", () => ({ getSetting: async () => { if (store.fail) throw new Error("db down"); return store.value; } }));
import { docsLinkingEnabled } from "./flags";

describe("docsLinkingEnabled", () => {
  beforeEach(() => { store.value = undefined; store.fail = false; });
  it("is off unless the setting is exactly true", async () => {
    for (const v of [undefined, null, false, "true", 1, "", {}]) { store.value = v; expect(await docsLinkingEnabled(), String(v)).toBe(false); }
    store.value = true;
    expect(await docsLinkingEnabled()).toBe(true);
  });
  it("an unreadable setting means off, never on", async () => {
    store.fail = true;
    expect(await docsLinkingEnabled()).toBe(false);
  });
});
