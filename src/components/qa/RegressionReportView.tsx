import Link from "next/link";
import type { TcmsApiFailure } from "@/lib/integrations/tcms/types";
import { flattenEntries, type DashRow } from "@/lib/qa/regressionDashboard";
import RegressionReportDashboard from "./RegressionReportDashboard";

export type RegressionReportState =
  | { kind: "unavailable"; reason: TcmsApiFailure; canConfigure: boolean }
  | { kind: "ready"; rows: DashRow[] };

/** What a person can do about each failure; never the address, the token or anything from the response. */
const UNAVAILABLE: Record<TcmsApiFailure, string> = {
  disabled: "TCMS is not connected yet.",
  misconfigured: "The TCMS connection settings are invalid.",
  unauthorized: "TCMS rejected the saved API token. It may be expired or revoked.",
  forbidden: "The saved TCMS token is not allowed to read the regression report (it needs the Regression Report read scope).",
  not_found: "TCMS has no regression report at the configured address.",
  rate_limited: "TCMS is rate limiting requests. Try again in a minute.",
  unavailable: "TCMS cannot be reached right now.",
  timeout: "TCMS took too long to answer.",
  redirected: "The configured TCMS address redirects somewhere else, which is not followed.",
  too_large: "The TCMS report is larger than this page will load.",
  bad_response: "TCMS answered, but not with a report this page understands.",
  error: "Something went wrong reading the TCMS report.",
};

export default function RegressionReportView({ state }: { state: RegressionReportState }) {
  if (state.kind === "ready") return <RegressionReportDashboard entries={flattenEntries(state.rows)} />;
  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Regression Execution Efficiency</h1>
        <p className="text-sm text-slate-500 mt-1">Regression execution time per release and squad, read from TCMS.</p>
      </div>
      <div className="bg-white rounded-xl border border-slate-200/80 shadow-xs p-8 text-center" role="status">
        <p className="text-sm font-medium text-slate-900">{UNAVAILABLE[state.reason]}</p>
        <p className="text-sm text-slate-500 mt-2">
          {state.canConfigure ? (
            <>
              Check the connection in{" "}
              <Link href="/settings/tcms" className="text-blue-700 hover:underline">
                Settings → Test Case Management Integration
              </Link>
              .
            </>
          ) : (
            "Ask an administrator to check the Test Case Management Integration in Settings."
          )}
        </p>
      </div>
    </div>
  );
}
