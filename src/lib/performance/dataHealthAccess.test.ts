import { beforeEach, describe, expect, it, vi } from "vitest";
import { testUser } from "@/lib/performance/test-fixtures";

const loadCtx = vi.fn();
vi.mock("./actor", () => ({ loadActorContext: (...a: unknown[]) => loadCtx(...a) }));

const { qualityScopeFor } = await import("./dataHealthAccess");

beforeEach(() => loadCtx.mockReset());

describe("qualityScopeFor", () => {
  it("is the viewer's own performance visibility, the same resolution the dashboards use", async () => {
    loadCtx.mockResolvedValue({ visibleIds: [4, 8] });
    expect(await qualityScopeFor(testUser({ role: "admin" }))).toEqual({ visibleIds: [4, 8] });
  });
  it("null (unrestricted) stays null, and an empty list stays empty: neither is turned into the other", async () => {
    loadCtx.mockResolvedValue({ visibleIds: null });
    expect(await qualityScopeFor(testUser())).toEqual({ visibleIds: null });
    loadCtx.mockResolvedValue({ visibleIds: [] });
    expect(await qualityScopeFor(testUser())).toEqual({ visibleIds: [] });
  });
  it("throws when the visibility cannot be resolved, rather than guessing", () => {
    // a context whose visibility cannot be read (the failure happens inside qualityScopeFor, not inside the mock)
    loadCtx.mockResolvedValue({
      get visibleIds(): never {
        throw new Error("db down");
      },
    });
    return expect(qualityScopeFor(testUser())).rejects.toThrow("db down");
  });
});
