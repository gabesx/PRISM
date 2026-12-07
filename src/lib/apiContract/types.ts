// Cookie-free and database-free on purpose: the API contract page and its drift test import this.

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * Who may call an endpoint, as the weakest requirement that is enforced in the route itself (or in the helper it calls).
 *  - public: no sign-in.
 *  - signed-in: any valid session, no permission needed.
 *  - access_performance: role/permission `access_performance` (admin, manager, supervisor, or a role granted it).
 *  - engineering: access_performance AND role admin/manager/supervisor (canViewEngineeringSections).
 *  - leadership: access_performance AND role admin/manager (canViewLeaderboard / canViewAlerts / canViewDataHealth).
 *  - manage_settings | manage_users | manage_roles | prism_manage: that delegated permission (admin by default).
 *  - capability: a named capability decides (delivery.*, quality.*, prism_* ...); list it in `requires`.
 *  - secret: a shared secret or signature (cron secret, webhook signature), not a session.
 */
export type AccessTier =
  | "public"
  | "signed-in"
  | "access_performance"
  | "engineering"
  | "leadership"
  | "manage_settings"
  | "manage_users"
  | "manage_roles"
  | "prism_manage"
  | "capability"
  | "secret";

export type EndpointDoc = {
  method: HttpMethod;
  /** Path as the route is mounted, e.g. "/api/performance/alerts" or "/api/prism/pull-requests/[id]/notes". */
  path: string;
  /** One sentence: what it does (verb first). */
  summary: string;
  access: AccessTier;
  /** Extra conditions on top of `access`, one short sentence each: named capabilities, feature switches, ownership, visibility scope, CSRF/JSON-only writes, rate limits, re-authentication. */
  restrictions: string[];
  /** Notable query/body inputs, one per entry, e.g. "from, to (ISO dates)". Optional. */
  inputs?: string[];
  /** What a caller outside the allowed group gets (e.g. "403", "404 so existence is not revealed"). Optional. */
  deniedAs?: string;
};

export type ApiArea = { id: string; label: string; blurb: string; endpoints: EndpointDoc[] };

export const ACCESS_LABEL: Record<AccessTier, string> = {
  public: "Public (no sign-in)",
  "signed-in": "Any signed-in user",
  access_performance: "Performance access",
  engineering: "Admin, manager or supervisor",
  leadership: "Admin or manager",
  manage_settings: "manage_settings (admin)",
  manage_users: "manage_users (admin)",
  manage_roles: "manage_roles (admin)",
  prism_manage: "prism_manage (admin)",
  capability: "Capability-gated",
  secret: "Shared secret / signature",
};
