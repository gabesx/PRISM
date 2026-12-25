import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import DocsError from "./error";
import Loading from "./loading";

describe("GitHub Docs loading and error pages", () => {
  it("speak about GitHub Docs, not pull requests", () => {
    for (const out of [renderToStaticMarkup(<Loading />), renderToStaticMarkup(<DocsError error={new Error("secret detail")} retry={() => undefined} />)]) {
      expect(out).toContain("GitHub Docs");
      expect(out).not.toMatch(/pull request|secret detail/i);
    }
  });
  it("Try again uses `retry`, which loads the page again (`reset` only renders the same failure)", () => {
    const retry = vi.fn();
    const find = (e: ReactElement<{ children?: unknown; onClick?: () => void }>): (() => void) | undefined => e.props.onClick ?? [e.props.children].flat().map((c) => (c && typeof c === "object" ? find(c as never) : undefined)).find(Boolean);
    find(DocsError({ error: null, retry }) as never)!();
    expect(retry).toHaveBeenCalledOnce();
  });
});
