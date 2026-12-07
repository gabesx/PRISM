import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import GithubDocsStatus from "./GithubDocsStatus";
import { SETUP_ISSUE_TEXT, type DocsSetupStatus } from "@/lib/prism/docs/status";

const base: DocsSetupStatus = { ready: true, issues: [], clientId: "set", clientSecret: "set", callbackUrl: "https://performance.example/api/prism/docs/connect/callback", linkedAccounts: 0 };
const html = (s: Partial<DocsSetupStatus> = {}) => renderToStaticMarkup(<GithubDocsStatus status={{ ...base, ...s }} />);

describe("GithubDocsStatus", () => {
  it("says Ready to connect, shows the callback URL to register, and zero linked accounts is just a number", () => {
    const out = html();
    expect(out).toContain("Ready to connect");
    expect(out).not.toContain("Setup needed");
    expect(out).toContain("https://performance.example/api/prism/docs/connect/callback");
    expect(out).toMatch(/Linked accounts<\/dt><dd>0</);
    expect(out).toContain("saved (encrypted)");
  });
  it("lists every issue in words and offers no callback URL when it cannot be built", () => {
    const out = html({ ready: false, clientId: "missing", clientSecret: "unreadable", callbackUrl: null, linkedAccounts: 2, issues: [{ code: "client_id_missing", message: SETUP_ISSUE_TEXT.client_id_missing }, { code: "contents_not_approved", message: SETUP_ISSUE_TEXT.contents_not_approved }] });
    expect(out).toContain("Setup needed");
    expect(out).toContain("not saved");
    expect(out).toContain("saved, but cannot be read");
    expect(out).toContain(SETUP_ISSUE_TEXT.contents_not_approved.replace(/'/g, "&#x27;"));
    expect(out).toContain("cannot be built yet");
    expect(out).toMatch(/Linked accounts<\/dt><dd>2</);
  });
  it("is a labelled region and points the administrator at the two fields on this tab as the only place to configure", () => {
    const out = html();
    expect(out).toContain('aria-labelledby="github-docs-status"');
    expect(out).toContain("there is no other place to do so");
  });
});
