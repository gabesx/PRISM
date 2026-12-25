import { describe, expect, it } from "vitest";
import { readBodyUpTo } from "./requestBody";

/** A body sent in chunks without a Content-Length; `sent` counts how much the reader asked for. */
function streamed(chunk: number, chunks: number) {
  const sent = { bytes: 0 };
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (sent.bytes >= chunk * chunks) return c.close();
      sent.bytes += chunk;
      c.enqueue(new Uint8Array(chunk).fill(97));
    },
  });
  return { sent, req: new Request("http://localhost/", { method: "POST", body, duplex: "half" } as RequestInit) };
}

describe("readBodyUpTo", () => {
  it("returns the exact bytes of a body within the limit, and an empty one as empty", async () => {
    const text = "h\u00e9llo";
    expect((await readBodyUpTo(new Request("http://localhost/", { method: "POST", body: text }), 100))?.toString("utf8")).toBe(text);
    expect((await readBodyUpTo(streamed(10, 3).req, 30))?.length).toBe(30);
    expect((await readBodyUpTo(new Request("http://localhost/", { method: "POST" }), 100))?.length).toBe(0);
  });
  it("stops reading at the limit when no length was declared, instead of holding the whole body first", async () => {
    const { req, sent } = streamed(1000, 1000);
    expect(await readBodyUpTo(req, 5000)).toBeNull();
    expect(sent.bytes).toBeLessThan(10_000); // of 1,000,000
  });
  it("refuses a declared length over the limit without reading at all", async () => {
    expect(await readBodyUpTo(new Request("http://localhost/", { method: "POST", body: "x", headers: { "content-length": "999" } }), 10)).toBeNull();
  });
});
