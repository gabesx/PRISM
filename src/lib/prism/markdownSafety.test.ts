import { describe, expect, it } from "vitest";
import { imageNote, safeLink } from "./markdownSafety";

const LS = String.fromCharCode(0x2028); // written as a character code: a literal line separator would end a regex or string literal in some tools

describe("safeLink", () => {
  it("accepts absolute http, https and mailto links and normalises them", () => {
    expect(safeLink("https://github.com/allofresh/repo/pull/1")).toBe("https://github.com/allofresh/repo/pull/1");
    expect(safeLink("  http://example.com/a b  ".trim().replace(" ", "%20"))).toBe("http://example.com/a%20b");
    expect(safeLink("mailto:someone@example.com")).toBe("mailto:someone@example.com");
    expect(safeLink("HTTPS://Example.COM/X")).toBe("https://example.com/X");
  });
  it("refuses every other scheme, in every disguise", () => {
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)", "java\nscript:alert(1)", "jav&#x61;script:alert(1)", "data:text/html,<script>alert(1)</script>", "vbscript:msgbox(1)", "file:///etc/passwd", "ftp://example.com/x", "blob:https://example.com/x", "about:blank", "javascript&colon;alert(1)", "\u0000javascript:alert(1)", `javascript:${LS}alert(1)`]) {
      expect(safeLink(bad), JSON.stringify(bad)).toBeNull();
    }
  });
  it("refuses protocol-relative, relative and empty links, links with credentials, and anything with whitespace or control characters inside", () => {
    for (const bad of ["//evil.example/x", "/relative/path", "relative/path", "#anchor", "?q=1", "", "   ", "https://user:pass@evil.example/", "https://trusted.example@evil.example/", "https://exa mple.com/", "https://example.com/\u0007"]) {
      expect(safeLink(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(safeLink(null)).toBeNull();
    expect(safeLink(undefined)).toBeNull();
    expect(safeLink("https://example.com/" + "a".repeat(2100))).toBeNull();
  });
});

describe("imageNote", () => {
  it("describes an image that is not loaded, with control characters removed and the length bounded", () => {
    expect(imageNote("a screenshot")).toBe("Image: a screenshot");
    expect(imageNote("")).toBe("Image");
    expect(imageNote(null)).toBe("Image");
    expect(imageNote("x\u0000y\n" + "z".repeat(300))).toHaveLength("Image: ".length + 120);
    expect(imageNote("x\u0000y")).toBe("Image: x y");
  });
});
