/**
 * Local-dev safety for the in-process sync ticker. A `.env` copied from
 * production (Supabase pooler URL) plus `npm run dev` used to tick every
 * minute against the remote database. Remote URLs now require an explicit
 * opt-in; local URLs still start on their own.
 */

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "postgres", "db"]);

function hostnameOf(databaseUrl: string): string | null {
  const trimmed = databaseUrl.trim();
  if (!trimmed) return null;
  try {
    const normalized = trimmed.replace(/^postgres(ql)?:/i, "http:");
    return new URL(normalized).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function databaseUrlLooksLocal(databaseUrl: string | undefined | null): boolean {
  if (!databaseUrl || !databaseUrl.trim()) return true;
  const host = hostnameOf(databaseUrl);
  if (!host) return /localhost|127\.0\.0\.1/i.test(databaseUrl);
  return LOCAL_HOSTS.has(host) || host.endsWith(".local") || host.endsWith(".internal");
}

export function localSyncOptIn(value: string | undefined | null): boolean {
  const v = (value ?? "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

export type LocalSyncTickerDecision = {
  start: boolean;
  reason: "remote-without-opt-in" | "ok";
  message: string | null;
};

export function shouldStartLocalSyncTicker(env: {
  DATABASE_URL?: string;
  PERF_ENABLE_LOCAL_SYNC?: string;
}): LocalSyncTickerDecision {
  if (!databaseUrlLooksLocal(env.DATABASE_URL) && !localSyncOptIn(env.PERF_ENABLE_LOCAL_SYNC)) {
    return {
      start: false,
      reason: "remote-without-opt-in",
      message:
        "[perf-sync] refusing to start the local auto-sync ticker because DATABASE_URL points at a remote database. Set PERF_ENABLE_LOCAL_SYNC=1 to opt in (this generates production traffic).",
    };
  }
  return { start: true, reason: "ok", message: null };
}
