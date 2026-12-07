# Infrastructure Verification Checklist (SEC-02, SEC-03, SEC-04)

Nothing in this file was verified against production. **Each row says who can confirm it.** No code was changed for these three findings, because every fix depends on an answer below and a wrong guess would either break sign-in (SEC-02), lock out a subdomain (SEC-03) or return 403 on every save (SEC-04).

Legend: **L** = verified locally, from the repository or a local build (evidence given). **I** = needs the infrastructure owner. **P** = needs the product owner.

## What the repository says about the deployment

| Fact | Source | Kind |
|---|---|---|
| PRISM has no login; it trusts `x-forwarded-email` (name: `x-forwarded-user`) from an upstream "catalogue" reverse proxy | `src/lib/auth.ts`, `README.md` | L |
| The README requires that the app is reachable only through the catalogue: "otherwise anyone can send the header" | `README.md` | L (a requirement, not a control) |
| The container binds `0.0.0.0:3000` and `EXPOSE 3000`; there is no compose file, proxy config or network policy in the repository | `docker/Dockerfile.web` | L |
| `PRISM_DEV_USER_EMAIL` stands in for the header only when `NODE_ENV !== "production"`; the image sets `NODE_ENV=production` | `src/lib/auth.ts`, `Dockerfile.web` | L |
| The app is published through a Tailscale Funnel, and `TRUSTED_PROXY_HOPS` defaults to 1 for it | `src/lib/clientIp.ts` header comment | L (a code comment; the live topology is **I**) |
| `APP_PUBLIC_URL` must be an `https` origin with no path (`http` only for localhost) | `src/lib/prism/docs/credentials.ts` | L |
| The only cookie the app sets is the OAuth state cookie: `httpOnly`, `sameSite: "lax"`; a comment says the GitHub return is a top-level GET. No session cookie is set by the app | `src/app/api/prism/docs/connect/route.ts` | L |
| The proxy's own session cookie (its name, `SameSite`, `Secure`, lifetime) is not visible to the app | n/a | **I** |

## Locally observed behaviour (built server, no proxy, headless Chrome and curl)

| Observation | Result |
|---|---|
| Request without the identity header | 401 |
| Request with a forged `x-forwarded-email` | passes the gate (the page then needs the database); with the seeded test database the PR list renders for any address |
| Response headers on every page | `Strict-Transport-Security: max-age=63072000` (no `includeSubDomains`, no `preload`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, static CSP (`frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`), and now the report-only script policy |
| `X-Powered-By: Next.js` | present |
| Origin check unit test (`src/lib/prism/origin.test.ts`) | accepts `Origin` equal to `Host`, or to the last `X-Forwarded-Host` entry; **rejects** a legitimate request when a proxy rewrites `Host` and sends no `X-Forwarded-Host`; accepts when no `Origin` and `Sec-Fetch-Site` is absent or `same-origin` |

## SEC-02: header identity

| # | Question | Why it matters | Kind | How to confirm | Decision it unlocks |
|---|---|---|---|---|---|
| 1 | Does the catalogue **remove or overwrite** any client-supplied `x-forwarded-email` / `x-forwarded-user` before forwarding? | If it only adds, a caller can send their own header | I | From outside: `curl -H 'x-forwarded-email: probe@example.test' https://<public host>/api/prism/me/repositories` while signed out; expect a redirect to sign-in or 401, never data. Then read the proxy config for the header rule | If yes: SEC-02 residual is only direct reachability (#2). If no: fix the proxy first (this is the real fix) |
| 2 | Is port 3000 of the app container **reachable by anything except the catalogue** (host port mapping, other containers on the same network, the Tailscale ACL, a Funnel pointed at the app instead of the catalogue)? | The README's whole security model rests on it | I | `docker ps` / compose network, host firewall, Tailscale ACL and Funnel config; from another machine on the network `curl -i http://<host>:3000/prism` must fail or return 401 | If reachable: bind to the proxy network only or `127.0.0.1`; optionally add a shared secret (below) |
| 3 | Is a defence-in-depth control wanted: a **proxy-added shared secret header** the app checks, or a signed identity header (JWT) it verifies? | Removes sole reliance on the network boundary | I + P | Decide with the catalogue owner. Needs a new env var on both sides and a rollout order (app accepts both, then proxy sends, then app requires) | Code change in `src/lib/auth.ts` (small, but cannot ship before the proxy sends it) |
| 4 | What is `TRUSTED_PROXY_HOPS` in production, and does it match the real number of proxies in front? | A wrong value shifts which `X-Forwarded-For` entry is trusted for rate limits | I | Compare with the proxy chain (Funnel + catalogue = 2?) | Config only |

## SEC-03: transport and headers

| # | Question | Kind | How to confirm | Decision it unlocks |
|---|---|---|---|---|
| 5 | Does the edge (Funnel / catalogue / CDN) already add `Strict-Transport-Security`, and with what value? Duplicate or conflicting values change the effective policy | I | `curl -sI https://<public host>/prism \| grep -i strict-transport` | Whether the app header is redundant or authoritative |
| 6 | Are **all subdomains** of the apex serving HTTPS only, with no HTTP-only internal tool? | I | Domain owner inventory (DNS zone, certificates) | `includeSubDomains` is safe only if yes. Without it the header protects only this host. `preload` is a separate, hard-to-undo step: do not add without a decision |
| 7 | Is the site always accessed over HTTPS (never plain HTTP on first visit)? | I | Redirect behaviour at the edge: `curl -sI http://<public host>/` | HSTS cannot protect a first plain-HTTP visit; an edge redirect is the control |
| 8 | Do the OAuth/GitHub flows open any **popup** that relies on `window.opener`? (Needed before adding `Cross-Origin-Opener-Policy`) | L + I | The connect flow is a full-page redirect (`connect/route.ts`, `callback/route.ts`), so `same-origin-allow-popups` looks safe; confirm no other opener use | COOP `same-origin-allow-popups` and CORP `same-origin` are low-risk additions once confirmed |
| 9 | Is `X-Powered-By: Next.js` wanted? | P | `poweredByHeader: false` in `next.config.ts` removes it | Cosmetic; not a finding |

## SEC-04: origin validation on mutating routes

Handler-by-handler status is in `05-remediation-log.md` (9 of 10 browser-facing mutating handlers have no `requestOriginAllowed` call; `docs/connection` DELETE has it; the webhook is HMAC-signed). Questions that decide the fix:

| # | Question | Kind | How to confirm | Decision it unlocks |
|---|---|---|---|---|
| 10 | What are the **proxy session cookie's attributes**: `SameSite` (Strict / Lax / None / unset), `Secure`, `HttpOnly`? | I | Browser dev tools after sign-in; or `curl -sI` the sign-in redirect | If `Strict` or `Lax` and no GET mutates state: a cross-site `fetch` or form POST is not sent the cookie, so exploitability is low and SEC-04 is defence in depth. If `None`/unset (browser default Lax, but verify): a cross-site POST with `Content-Type: text/plain` can reach the JSON handlers |
| 11 | Does the proxy forward **`Host` unchanged**, or rewrite it to an internal name? Does it send **`X-Forwarded-Host`**? | I | Echo the headers the app sees: e.g. temporarily log `host` and `x-forwarded-host` on one request, or read the proxy config | If `Host` is rewritten and no `X-Forwarded-Host`: enabling the existing check on all handlers returns 403 for every legitimate save (proved by the unit test). Then the check must compare against `APP_PUBLIC_URL` instead |
| 12 | Is `X-Forwarded-Host` **overwritten** by the proxy (not appended to)? `requestOriginAllowed` trusts the last entry | I | Proxy config | If it is only appended and the app is directly reachable, a caller can forge both `Origin` and `X-Forwarded-Host`: the check protects browsers, not attackers (that is the intended scope, but record it) |
| 13 | Does **"Unlink GitHub"** (the one route that already checks the origin) work in production? | I | Use it once and read the response | If it returns 403 in production, the deployment is case 11 and the existing check is already broken: found without any change |
| 14 | Which of the 9 handlers are called by something other than this app's own browser code (scripts, other services)? | I + P | Access logs for `/api/prism/*` by `User-Agent` and `Origin` | Non-browser callers send no `Origin`/`Sec-Fetch-Site`, which the check allows, so they keep working |

Proposed fix once #10-#14 are answered (not implemented): one shared helper used by all 9 handlers: allow when `Origin` matches `APP_PUBLIC_URL` (or `Host`/`X-Forwarded-Host` per #11), else when `Sec-Fetch-Site` is `same-origin` or absent; require `Content-Type: application/json` in `readJson`; add one route test per handler. Rollout: log-only first (count would-be rejections), then enforce.

## Things this file does not decide

SEC-01's enforcement date depends on production CSP reports, not on this checklist (see `07-final-remediation-report.md`).
