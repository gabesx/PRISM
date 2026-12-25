import { afterEach, expect, it, vi } from "vitest";
import { forgetAll, recall, remember } from "./readerMemory";

afterEach(() => { forgetAll(); vi.unstubAllGlobals(); });

it("never keeps anything on the server, where the memory would be shared between people", () => {
  remember("search:42", "private name");
  expect(recall("search:42")).toBeUndefined();
});
it("keeps it in the browser", () => {
  vi.stubGlobal("window", {});
  remember("zoom", 120);
  expect(recall("zoom")).toBe(120);
});
