/**
 * Infrastructure failures in the authentication path (the database could not be reached or answered with an error) are
 * logged apart from invalid credentials, under one greppable prefix, so monitoring can alert on `[auth:infra]` without
 * counting every mistyped password. Only the error's name and Prisma/PostgreSQL code are logged: error messages from the
 * database layer can contain query text and parameter values.
 */
export type AuthInfraStage =
  | "throttle"
  | "user_lookup"
  | "session_create"
  | "session_verify"
  | "session_touch"
  | "session_revoke"
  | "legacy_cutoff"
  | "oidc_discovery"
  | "oidc_flow"
  | "oidc_start"
  | "oidc_callback"
  | "link_challenge"
  | "identity"
  | "audit";

export function describeError(error: unknown): string {
  const e = error as { name?: unknown; code?: unknown } | null;
  const name = typeof e?.name === "string" ? e.name : typeof error;
  const code = typeof e?.code === "string" || typeof e?.code === "number" ? ` code=${String(e.code).slice(0, 16)}` : "";
  return `${name.slice(0, 60)}${code}`;
}

export function logAuthInfra(stage: AuthInfraStage, error: unknown): void {
  console.error(`[auth:infra] stage=${stage} error=${describeError(error)}`);
}

/** Thrown when authoritative authentication state cannot be verified. Callers must treat the request as NOT authenticated. */
export class AuthInfrastructureError extends Error {
  constructor(readonly stage: AuthInfraStage, options?: { cause?: unknown }) {
    super("Authentication service unavailable.", options);
    this.name = "AuthInfrastructureError";
  }
}
