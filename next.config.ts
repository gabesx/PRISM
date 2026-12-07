import type { NextConfig } from "next";

// No script-src: Next's inline bootstrap scripts need nonces to pass a strict
// CSP, and a half-working one would break pages. These directives block
// clickjacking, <base> hijacking, plugin content and cross-origin form posts
// without touching script loading.
const CSP = "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";

// Branding images are bytes, never documents: nothing in them may load, run or frame anything.
const ASSET_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

const securityHeaders = (csp: string) => [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000" },
];

const nextConfig: NextConfig = {
  output: "standalone",
  // Next buffers a request body that passes through the proxy, 10 MB by default and truncated beyond it. The branding upload can carry a
  // mascot sheet up to the largest cap an administrator may set (16 MB) plus the other images, so allow for that.
  experimental: { proxyClientMaxBodySize: "24mb" },
  // The PDF export reads the bundled Noto Sans files at run time; nothing imports them, so tracing would otherwise skip them.
  outputFileTracingIncludes: { "/api/qa/test-report-completion/pdf": ["./assets/fonts/*.ttf"] },
  // Development logs every request URL with its query string. The OIDC callback's query holds the authorization code and state;
  // they are single-use and short-lived, but they have no business in a log, so that one path is not logged at all.
  logging: { incomingRequests: { ignore: [/\/api\/auth\/google\/callback/] } },
  async headers() {
    // Two rules that do not overlap: a header set by a matching catch-all would replace the asset route's own CSP.
    return [
      // Next never compresses a route handler's JSON on its own: sendResponse appends the handler's Content-Type with
      // res.appendHeader, which Node stores as an array, and the compression middleware's filter only accepts a string
      // ("[ 'application/json' ] not compressible"). A Content-Type already set on res as a string is not appended over, so
      // pre-setting it here for the two endpoints that return multi-megabyte JSON lets Next's built-in gzip apply to them.
      { source: "/api/qa/rituals", headers: [{ key: "Content-Type", value: "application/json" }] },
      { source: "/api/performance/workload", headers: [{ key: "Content-Type", value: "application/json" }] },
      { source: "/api/public/brand/:path*", headers: securityHeaders(ASSET_CSP) },
      { source: "/((?!api/public/brand/).*)", headers: securityHeaders(CSP) },
    ];
  },
};

export default nextConfig;
