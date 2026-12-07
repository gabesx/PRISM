/**
 * The Regression Report's data: te-tcms's regression-runs report, read through the TCMS API client with the connection saved in Settings
 * (Test Case Management Integration), falling back to the environment. Server-side only (the client is banned from browser bundles).
 * The client itself is shared with the other TCMS readers (see connection.ts).
 */
import { resolveTcmsClient } from "./connection";
import type { TcmsApiFailure } from "./client";
import { readRegressionRows, type RegressionRow } from "./regressionRows";
import type { TcmsRegressionRun } from "./types";

export type RegressionReportResult = { ok: true; rows: RegressionRow[] } | { ok: false; reason: TcmsApiFailure };

export async function loadRegressionReport(): Promise<RegressionReportResult> {
  const conn = await resolveTcmsClient();
  if (!conn.ok) return { ok: false, reason: conn.reason };
  const res = await conn.client.get<TcmsRegressionRun[]>("regressionRuns");
  if (!res.ok) return { ok: false, reason: res.reason };
  return { ok: true, rows: readRegressionRows(res.data) };
}
