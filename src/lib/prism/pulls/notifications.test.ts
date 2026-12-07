import { describe, expect, it } from "vitest";
import { excerptOf } from "./notifications";

describe("excerptOf", () => {
  it("is one line of plain text: Markdown marks, links, code blocks and runs of spaces are flattened", () => {
    expect(excerptOf("**Hi** @Rina,\n\n  see [the doc](https://x.test/a) and `foo`\n```js\nalert(1)\n```\nthanks")).toBe("Hi @Rina, see the doc and foo code thanks");
  });
  it("cuts a long comment with an ellipsis and leaves a short one whole", () => {
    expect(excerptOf("short")).toBe("short");
    const long = excerptOf("word ".repeat(100));
    expect(long.length).toBeLessThanOrEqual(140);
    expect(long.endsWith("…")).toBe(true);
  });
});
