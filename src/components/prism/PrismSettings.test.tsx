import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HealthSnapshot } from "@/lib/prism/installations";
import PrismSettings from "./PrismSettings";

const health = (over: Partial<HealthSnapshot> = {}): HealthSnapshot => ({
  state: "error",
  reasons: ["The installation holds permissions beyond Phase A (contents:write)."],
  enabled: true,
  config: { appId: true, privateKey: true, webhookSecret: false },
  accountLogin: "allofresh",
  installations: [
    { id: 1, githubId: "9001", accountLogin: "allofresh", accountType: "Organization", status: "active", repositorySelection: "selected", permissions: { metadata: "read", contents: "write" }, permissionDrift: ["contents:write"], permissionSet: null, lastCheckedAt: null, lastOkAt: null, lastErrorCode: "forbidden" },
  ],
  repositories: { discovered: 1, onboarded: 0, disabled: 0, removed: 0 },
  sync: { enabled: false, repositories: [], queue: { pending: 0, inFlight: 0, dead: 0, oldestPendingSeconds: null } },
  inbox: { received: 0, processing: 0, failed: 1, oldestPendingSeconds: null, lastReceivedAt: null },
  ...over,
});

describe("PrismSettings markup (server render)", () => {
  const html = renderToStaticMarkup(<PrismSettings initialHealth={health()} />);

  it("states the health, its reasons, and the drift, in words (not colour alone)", () => {
    expect(html).toContain("Needs attention");
    expect(html).toContain("contents:write");
    expect(html).toContain("forbidden");
  });
  it("reports the deployment values as present or missing, never their content", () => {
    expect(html).toContain("set in the environment");
    expect(html).toContain("missing");
    expect(html).not.toMatch(/PRIVATE KEY|PRISM_GITHUB|webhook-secret/);
  });
  it("is labelled for assistive technology: a live status region, labelled form fields and tables with captions", () => {
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toMatch(/<label[^>]*>[\s\S]*GitHub account whose installation to trust[\s\S]*<input/);
    expect(html).toContain('<caption class="sr-only">Installations</caption>');
    for (const section of ["prism-conn", "prism-repos", "prism-access"]) expect(html).toContain(`aria-labelledby="${section}"`);
  });
  it("says that administering PRISM does not give repository access, and that commenting is not live yet", () => {
    expect(html).toContain("Administering PRISM does not give access to any repository");
    expect(html).toContain("Commenting arrives in a later phase");
  });
  it("disables Check now while PRISM is off, and shows the switch state", () => {
    const off = renderToStaticMarkup(<PrismSettings initialHealth={health({ enabled: false, state: "not_configured", reasons: [] })} />);
    expect(off).toMatch(/<button[^>]*disabled=""[^>]*>Check now<\/button>/);
    expect(off).toContain("Not configured");
  });
});
