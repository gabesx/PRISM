/**
 * The one TCMS client for every server-side reader (the Regression Report, the Quality Coverage TCMS section). Server-side only.
 *
 * One client instance is kept per distinct connection so its cool-down after an outage or a rejected token, and its cap of three requests in flight, are
 * shared by every page: two readers must not each be allowed to put three requests on te-tcms's three-connection pool. Saving a new address or token
 * in Settings gives a fresh client; an unchanged one keeps protecting TCMS from repeated failing calls.
 */
import { TcmsApiClient, type TcmsApiFailure } from "./client";
import { resolveTcmsApiConfig } from "./settings";

let current: { fingerprint: string; client: TcmsApiClient } | undefined;

export type TcmsConnection = { ok: true; client: TcmsApiClient; baseUrl: string } | { ok: false; reason: Extract<TcmsApiFailure, "disabled" | "misconfigured"> };

export async function resolveTcmsClient(): Promise<TcmsConnection> {
  const cfg = await resolveTcmsApiConfig();
  if (cfg.state === "disabled") return { ok: false, reason: "disabled" };
  if (cfg.state === "invalid") return { ok: false, reason: "misconfigured" };
  const fingerprint = `${cfg.config.baseUrl}|${cfg.config.timeoutMs}|${cfg.config.token}`;
  if (current?.fingerprint !== fingerprint) current = { fingerprint, client: new TcmsApiClient(cfg.config) };
  return { ok: true, client: current.client, baseUrl: cfg.config.baseUrl };
}
