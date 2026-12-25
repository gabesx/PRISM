import { afterEach, describe, expect, it, vi } from "vitest";
import { requestJson } from "./api";

const answer = (f: () => Promise<Response>) => vi.stubGlobal("fetch", vi.fn(f));
afterEach(() => vi.unstubAllGlobals());

describe("requestJson", () => {
  it("returns the data of a successful answer and sends a JSON body", async () => {
    answer(async () => Response.json({ success: true, n: 1 }));
    expect(await requestJson("/x", { method: "PUT", body: { a: 1 } })).toEqual({ ok: true, data: { success: true, n: 1 } });
    expect(vi.mocked(fetch).mock.calls[0][1]).toMatchObject({ method: "PUT", body: '{"a":1}', headers: { "content-type": "application/json" } });
  });
  it("gives the server's message, or the fallback when there is none", async () => {
    answer(async () => Response.json({ message: "Too short." }, { status: 422 }));
    expect(await requestJson("/x")).toEqual({ ok: false, status: 422, message: "Too short." });
    answer(async () => new Response("<html>", { status: 502 }));
    expect(await requestJson("/x", { fallback: "Could not save." })).toEqual({ ok: false, status: 502, message: "Could not save." });
  });
  it("does not take a page (a sign-in form, say) for a success, and reports a network failure", async () => {
    answer(async () => new Response("<html>", { status: 200 }));
    expect((await requestJson("/x")).ok).toBe(false);
    answer(async () => { throw new TypeError("offline"); });
    expect(await requestJson("/x")).toMatchObject({ ok: false, status: 0 });
  });
});
