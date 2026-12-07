import { expect, test } from "@playwright/test";

// SEC-01: the script policy (src/proxy.ts). By default it is Content-Security-Policy-Report-Only, so a violation is reported, never blocked.
// These tests are the evidence the report-only phase needs: real pages, real hydration, zero violations.
const PAGES = ["/prism", "/settings"];

test("each document gets its own nonce, and the static policy stays enforced beside the report-only one", async ({ request }) => {
  const a = await request.get("/prism");
  const b = await request.get("/prism");
  const ro = a.headers()["content-security-policy-report-only"] ?? "";
  expect(ro).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]{24}' 'strict-dynamic'/);
  expect(ro).not.toContain("unsafe-inline");
  expect(ro).not.toContain("unsafe-eval");
  expect(ro).not.toBe(b.headers()["content-security-policy-report-only"]);
  expect(a.headers()["content-security-policy"]).toContain("frame-ancestors 'none'"); // never weakened or replaced
  expect(a.headers()["reporting-endpoints"]).toBe('csp="/api/csp-report"');
  const nonce = /'nonce-([^']+)'/.exec(ro)![1];
  expect(await a.text()).toContain(`nonce="${nonce}"`); // the inline theme script and Next's own scripts carry it
});

for (const path of PAGES) {
  test(`${path} hydrates and runs the theme script with no policy violation`, async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { __v: string[] }).__v = [];
      document.addEventListener("securitypolicyviolation", (e) => (window as unknown as { __v: string[] }).__v.push(`${e.effectiveDirective} ${e.blockedURI}`));
      localStorage.setItem("prism-theme", "dark");
    });
    await page.goto(path);
    await expect(page.locator("html")).toHaveClass(/dark/); // the nonce'd inline script ran before first paint
    await page.getByRole("button", { name: /^Notifications/ }).click(); // a client-side interaction proves hydration
    await expect(page.getByRole("region", { name: "Notifications" })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __v: string[] }).__v)).toEqual([]);
  });
}

test("an injected inline event handler is reported as a violation (the control)", async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { __v: string[] }).__v = [];
    document.addEventListener("securitypolicyviolation", (e) => (window as unknown as { __v: string[] }).__v.push(e.effectiveDirective));
  });
  await page.goto("/prism");
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" onload="window.__x=1">'));
  await expect.poll(() => page.evaluate(() => (window as unknown as { __v: string[] }).__v)).toContain("script-src-attr");
});

test("the report endpoint accepts a small report and answers 204 without a body", async ({ request }) => {
  const r = await request.post("/api/csp-report", { data: JSON.stringify({ "csp-report": { "violated-directive": "script-src-elem", "blocked-uri": "inline", "document-uri": "http://x/p?q=1" } }), headers: { "content-type": "application/csp-report" } });
  expect(r.status()).toBe(204);
  expect(await r.text()).toBe("");
});
