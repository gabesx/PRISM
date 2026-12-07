import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NoAccessNotice } from "./FeatureGate";

describe("NoAccessNotice", () => {
  it("tells the person their role does not include the page, and links back to PRISM", () => {
    const html = renderToStaticMarkup(<NoAccessNotice />);
    expect(html).toContain("have access to this page");
    expect(html).toContain("Your role");
    expect(html).toContain('href="/prism"');
  });
  it("does not link back to PRISM when that page is the one denied", () => {
    const html = renderToStaticMarkup(<NoAccessNotice homeDenied />);
    expect(html).not.toContain('href="/prism"');
    expect(html).toContain('href="/settings/account"');
  });
});
