import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }) }));
import GithubIntegration from "./GithubIntegration";

const html = (o: Partial<Parameters<typeof GithubIntegration>[0]> = {}) =>
  renderToStaticMarkup(<GithubIntegration configured connection={{ status: "none" }} connected={false} error={null} {...o} />);

describe("My account > Integrations > GitHub", () => {
  it("offers to link when set up and not linked, returning to this tab", () => {
    const out = html();
    expect(out).toContain("Link GitHub account");
    expect(out).toContain("/api/prism/docs/connect?next=%2Fsettings%2Faccount%3Ftab%3Dintegrations");
    expect(out).not.toContain("Disconnect");
  });
  it("says so, and offers no link, when an administrator has not set GitHub Docs up", () => {
    const out = html({ configured: false });
    expect(out).toContain("not set up yet");
    expect(out).not.toContain("Link GitHub account");
  });
  it("shows the linked login with Open GitHub Docs and Disconnect", () => {
    const out = html({ connection: { status: "active", githubLogin: "alice", githubUserId: "1001" } });
    expect(out).toContain("@alice");
    expect(out).toContain("Open GitHub Docs");
    expect(out).toContain("Disconnect GitHub");
    expect(out).not.toContain("1001");
  });
  it("offers Reconnect when the link expired or was revoked", () => {
    const out = html({ connection: { status: "needs_reconnect", githubLogin: "alice", githubUserId: "1001" } });
    expect(out).toContain("Reconnect GitHub");
    expect(out).not.toContain("Open GitHub Docs");
  });
  it("shows a fixed message for a known error code and never echoes an unknown one", () => {
    expect(html({ error: "denied" })).toContain("GitHub authorization was cancelled.");
    const out = html({ error: "<script>x</script>" });
    expect(out).toContain("Could not link GitHub.");
    expect(out).not.toContain("<script>");
    expect(html({ connected: true })).toContain("GitHub linked.");
  });
  it("is read-only in words: PRISM never changes anything on GitHub", () => {
    expect(html()).toContain("never changes anything on GitHub");
  });
});
