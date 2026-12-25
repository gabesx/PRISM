import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: () => null }));
const { disconnectNotice } = await import("./GithubProfileMenu");

describe("disconnectNotice", () => {
  it("says so when nothing was disconnected (it used to fail silently)", () => {
    expect(disconnectNotice({ ok: false, status: 500, message: "Could not disconnect. Try again." })).toEqual({ ok: false, text: "Could not disconnect. Try again." });
  });
  it("tells apart unlinked, and unlinked here but not confirmed by GitHub", () => {
    expect(disconnectNotice({ ok: true, data: { disconnected: true, revoked: true } }).text).toContain("no longer linked");
    expect(disconnectNotice({ ok: true, data: { disconnected: true } }).text).toContain("no longer linked");
    expect(disconnectNotice({ ok: true, data: { disconnected: true, revoked: false } }).text).toContain("GitHub could not confirm");
  });
});
