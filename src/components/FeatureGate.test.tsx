import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NoAccessNotice } from "./FeatureGate";

describe("NoAccessNotice", () => {
  it("tells the person their role does not include the page, and links back to Team Performance", () => {
    const html = renderToStaticMarkup(<NoAccessNotice />);
    expect(html).toContain("have access to this page");
    expect(html).toContain("Your role");
    expect(html).toContain('href="/performance"');
  });
  it("does not link back to Team Performance when that page is the one denied", () => {
    const html = renderToStaticMarkup(<NoAccessNotice homeDenied />);
    expect(html).not.toContain('href="/performance"');
    expect(html).toContain('href="/settings/account"');
  });
});
