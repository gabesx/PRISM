import { beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { SignJWT } from "jose";

process.env.SESSION_SECRET = "proxy-test-secret-not-used-anywhere-else-0123456789";
const { proxy, config } = await import("./proxy");

const key = (secret: string) => new TextEncoder().encode(secret);
async function token(
  claims: Record<string, unknown> = {},
  opts: { secret?: string; expires?: string | number } = {}
) {
  return new SignJWT({ sub: "1", sv: 0, mcp: false, ...claims })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(opts.expires ?? "1h")
    .sign(key(opts.secret ?? process.env.SESSION_SECRET!));
}

const req = (path: string, cookie?: string) =>
  new NextRequest(`http://localhost${path}`, cookie ? { headers: { cookie: `session=${cookie}` } } : undefined);

const passesThrough = (res: Response) => res.headers.get("x-middleware-next") === "1";
const redirectTo = (res: Response) => {
  const location = res.headers.get("location");
  return location ? new URL(location) : null;
};

beforeEach(() => {
  process.env.SESSION_SECRET = "proxy-test-secret-not-used-anywhere-else-0123456789";
});

describe("proxy — signed out", () => {
  it("sends a page request to /login, remembering where it was headed", async () => {
    const res = await proxy(req("/performance/workload"));
    expect(res.status).toBe(307);
    const to = redirectTo(res)!;
    expect(to.pathname).toBe("/login");
    expect(to.searchParams.get("next")).toBe("/performance/workload");
  });

  it("remembers the query too, so a link to one report lands on that report after sign-in", async () => {
    const res = await proxy(req("/qa/test-report-completion?id=2&squad=CSE"));
    expect(redirectTo(res)!.searchParams.get("next")).toBe("/qa/test-report-completion?id=2&squad=CSE");
  });

  it("keeps just the path when the query is too long to store", async () => {
    const res = await proxy(req(`/qa/test-report-completion?q=${"x".repeat(300)}`));
    expect(redirectTo(res)!.searchParams.get("next")).toBe("/qa/test-report-completion");
  });

  it("answers an API request with 401 JSON, not a redirect", async () => {
    const res = await proxy(req("/api/performance"));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ success: false, message: "Unauthenticated." });
  });

  it("lets the public paths through: the login page, the terms page, the login API and the cron endpoint", async () => {
    for (const path of ["/login", "/login/link", "/terms", "/api/auth/login", "/api/cron/sync"]) {
      expect(passesThrough(await proxy(req(path))), path).toBe(true);
    }
  });

  it("does not treat look-alike paths as public (exact match, not prefix)", async () => {
    for (const path of ["/login/extra", "/login/link/x", "/api/auth/login/x", "/api/cron/sync/run", "/api/cron", "/loginx", "/terms/extra"]) {
      const res = await proxy(req(path));
      expect(passesThrough(res), path).toBe(false);
    }
  });

  it("every other API route is closed, including the privileged ones", async () => {
    for (const path of ["/api/settings/users", "/api/performance/sync", "/api/performance/backfill", "/api/qa/rituals/in-progress"]) {
      expect((await proxy(req(path))).status, path).toBe(401);
    }
  });
});

describe("proxy — cookies that must not authenticate", () => {
  it.each([
    ["garbage", async () => "not-a-jwt"],
    ["signed with another secret", async () => token({}, { secret: "another-secret-entirely-0123456789abcdef" })],
    ["expired", async () => token({}, { expires: Math.floor(Date.now() / 1000) - 60 })],
    ["an unsigned (alg none) token", async () => {
      const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
      return `${b64({ alg: "none", typ: "JWT" })}.${b64({ sub: "1", exp: Math.floor(Date.now() / 1000) + 3600 })}.`;
    }],
  ])("%s → treated as signed out", async (_label, make) => {
    const cookie = await make();
    expect((await proxy(req("/api/performance", cookie))).status).toBe(401);
    expect(redirectTo(await proxy(req("/performance", cookie)))?.pathname).toBe("/login");
  });

  it("fails closed when SESSION_SECRET is not configured, even for a token that was valid", async () => {
    const cookie = await token();
    delete process.env.SESSION_SECRET;
    expect((await proxy(req("/api/performance", cookie))).status).toBe(401);
  });
});

describe("proxy — signed in", () => {
  it("lets a valid session through to pages and APIs", async () => {
    const cookie = await token();
    expect(passesThrough(await proxy(req("/performance", cookie)))).toBe(true);
    expect(passesThrough(await proxy(req("/api/performance", cookie)))).toBe(true);
  });

  it("skips the login page for someone already signed in", async () => {
    const to = redirectTo(await proxy(req("/login", await token())));
    expect(to?.pathname).toBe("/performance");
  });

  it("does not bounce a stale session away from the login page when the app marked it expired (no redirect loop)", async () => {
    const cookie = await token();
    expect(passesThrough(await proxy(req("/login?session=expired", cookie)))).toBe(true);
    expect(redirectTo(await proxy(req("/login?next=%2F", cookie)))?.pathname).toBe("/performance"); // an ordinary visit still skips it
  });

  it("a signed-in user still reaches the login API (to sign in as someone else)", async () => {
    expect(passesThrough(await proxy(req("/api/auth/login", await token())))).toBe(true);
  });

  it("the proxy checks identity only: role checks are each route's job", async () => {
    // A manager's valid cookie passes the proxy for an admin-only path; the route must refuse it
    // (covered by src/app/api/authorization.test.ts).
    expect(passesThrough(await proxy(req("/api/settings/users", await token({ sub: "2" }))))).toBe(true);
  });
});

describe("proxy — forced password change (mcp flag in the signed token)", () => {
  it("sends every page except the account page to /settings/account", async () => {
    const cookie = await token({ mcp: true });
    for (const path of ["/performance", "/settings", "/leaderboard", "/qa/rituals", "/qa/test-report-completion"]) {
      expect(redirectTo(await proxy(req(path, cookie)))?.pathname, path).toBe("/settings/account");
    }
  });

  it("answers APIs with 403, except the password change, logout and the account page", async () => {
    const cookie = await token({ mcp: true });
    const blocked = await proxy(req("/api/performance", cookie));
    expect(blocked.status).toBe(403);
    expect((await blocked.json()).message).toBe("Password change required.");
    for (const path of ["/settings/account", "/api/auth/change-password", "/api/auth/logout"]) {
      expect(passesThrough(await proxy(req(path, cookie))), path).toBe(true);
    }
  });

  it("only the exact allowed paths are exempt", async () => {
    const cookie = await token({ mcp: true });
    expect(redirectTo(await proxy(req("/settings/account/extra", cookie)))?.pathname).toBe("/settings/account");
    expect((await proxy(req("/api/auth/change-password/x", cookie))).status).toBe(403);
  });

  it("a truthy-but-not-true flag does not count as a pending change, and is not a way around it", async () => {
    // Pins current behavior: only the boolean true triggers the forced change.
    expect(passesThrough(await proxy(req("/performance", await token({ mcp: "true" }))))).toBe(true);
  });
});

describe("proxy matcher", () => {
  const matcher = new RegExp(`^${config.matcher[0]}$`);
  it("covers app pages and API routes", () => {
    for (const path of ["/performance", "/api/performance", "/settings/users", "/api/cron/sync"]) {
      expect(matcher.test(path), path).toBe(true);
    }
  });
  it("skips static assets and images only", () => {
    for (const path of ["/_next/static/chunks/a.js", "/_next/image", "/favicon.ico", "/logo.svg", "/a.png"]) {
      expect(matcher.test(path), path).toBe(false);
    }
  });
});

describe("proxy — missing resources are 404s, not login redirects", () => {
  it("answers a signed-out script, stylesheet or source-map request with a plain-text 404", async () => {
    for (const path of ["/_vercel/insights/script.js", "/_vercel/speed-insights/script.js", "/x.mjs", "/x.css", "/x.js.map", "/A.JS"]) {
      const res = await proxy(req(path));
      expect(res.status, path).toBe(404);
      expect(res.headers.get("location"), path).toBeNull();
      expect(res.headers.get("content-type"), path).toMatch(/^text\/plain/);
    }
  });

  it("does not fake a success: the body is not JavaScript and the status is never 2xx/3xx", async () => {
    const res = await proxy(req("/_vercel/insights/script.js"));
    expect(res.ok).toBe(false);
    expect(await res.text()).toBe("Not Found");
  });

  it("still redirects a signed-out page request, and keeps API paths on 401 JSON", async () => {
    expect(redirectTo(await proxy(req("/performance")))?.pathname).toBe("/login");
    expect((await proxy(req("/api/x.js"))).status).toBe(401);
  });

  it("opens nothing: a signed-in request for such a path passes to Next, which owns the 404", async () => {
    expect(passesThrough(await proxy(req("/_vercel/insights/script.js", await token())))).toBe(true);
  });

  it("leaves /login public, with no resource rule in its way", async () => {
    expect(passesThrough(await proxy(req("/login")))).toBe(true);
  });
});

describe("proxy — public login config", () => {
  it("is reachable signed out (the login page needs it) but only that exact path", async () => {
    expect(passesThrough(await proxy(req("/api/public/login-config")))).toBe(true);
    const sibling = await proxy(req("/api/public/login-config/extra"));
    expect(sibling.status).toBe(401);
  });
});

describe("proxy — Google sign-in", () => {
  it("opens exactly the three routes a signed-out visitor needs, and keeps every signed-in one closed", async () => {
    for (const path of ["/api/auth/google/start", "/api/auth/google/callback", "/api/auth/google/link-confirm"]) {
      expect(passesThrough(await proxy(req(path))), path).toBe(true);
    }
    for (const path of [
      "/api/auth/google/callback/x",
      "/api/auth/google",
      "/api/auth/reauth",
      "/api/auth/set-password",
      "/api/auth/identities/unlink",
      "/api/settings/auth",
      "/api/settings/auth/google",
      "/api/settings/users/identity",
    ]) {
      expect((await proxy(req(path))).status, path).toBe(401);
    }
  });
});

describe("proxy — public branding images", () => {
  it("lets the login page load them signed out, under that prefix only", async () => {
    expect(passesThrough(await proxy(req("/api/public/brand/logo_light")))).toBe(true);
    expect(passesThrough(await proxy(req("/api/public/brand/favicon")))).toBe(true);
    expect((await proxy(req("/api/public/other"))).status).toBe(401);
    expect((await proxy(req("/api/public/brandx/logo_light"))).status).toBe(401);
    expect((await proxy(req("/api/settings/branding"))).status).toBe(401);
  });
});
