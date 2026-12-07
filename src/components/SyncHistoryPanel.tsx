// Shared by Jira/GitHub sync history and the two digest send histories — same
// shape (status/trigger/scope/summary/error), different data source.
export type HistoryRunRow = {
  id: number;
  status: string;
  scope: string;
  mode: string | null;
  trigger: "cron" | "manual" | "unknown";
  startedAt: string;
  finishedAt: string | null;
  summaryLine: string | null;
  error: string | null;
};

type Props = {
  title: string;
  emptyLabel: string;
  runs: HistoryRunRow[];
};

function statusTone(status: string): string {
  if (status === "success") return "bg-emerald-50 text-emerald-800 ring-emerald-200";
  if (status === "failed") return "bg-rose-50 text-rose-800 ring-rose-200";
  if (status === "running") return "bg-amber-50 text-amber-900 ring-amber-200";
  if (status === "skipped") return "bg-amber-50 text-amber-800 ring-amber-200";
  return "bg-slate-50 text-slate-700 ring-slate-200";
}

function triggerTone(trigger: HistoryRunRow["trigger"]): string {
  if (trigger === "cron") return "bg-sky-50 text-sky-800 ring-sky-200";
  if (trigger === "manual") return "bg-violet-50 text-violet-800 ring-violet-200";
  return "bg-slate-50 text-slate-500 ring-slate-200";
}

function triggerLabel(trigger: HistoryRunRow["trigger"]): string {
  if (trigger === "cron") return "Cron";
  if (trigger === "manual") return "Manual";
  return "Unknown";
}

function formatWhen(iso: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Jakarta",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 16).replace("T", " ");
  }
}

function durationLabel(startedAt: string, finishedAt: string | null): string | null {
  if (!finishedAt) return null;
  const ms = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${ms}ms`;
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem ? `${min}m ${rem}s` : `${min}m`;
}

export default function SyncHistoryPanel({ title, emptyLabel, runs }: Props) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="border-b border-slate-100 px-5 py-4">
        <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        <p className="mt-0.5 text-xs text-slate-500">
          Recent automatic and manual runs. Times are Jakarta (WIB).
        </p>
      </div>
      {runs.length === 0 ? (
        <p className="px-5 py-6 text-sm text-slate-500">{emptyLabel}</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {runs.map((run) => {
            const duration = durationLabel(run.startedAt, run.finishedAt);
            return (
              <li key={run.id} className="px-5 py-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${statusTone(run.status)}`}
                      >
                        {run.status}
                      </span>
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${triggerTone(run.trigger)}`}
                        title={
                          run.trigger === "cron"
                            ? "Started by the system schedule / cron"
                            : run.trigger === "manual"
                              ? "Started by a user from Settings"
                              : "Older run recorded before trigger labels existed"
                        }
                      >
                        {triggerLabel(run.trigger)}
                      </span>
                      {run.mode ? (
                        <span className="text-[11px] font-medium uppercase tracking-wide text-slate-400">
                          {run.mode}
                        </span>
                      ) : null}
                      <span className="text-xs tabular-nums text-slate-500">
                        {formatWhen(run.startedAt)}
                        {duration ? ` · ${duration}` : ""}
                      </span>
                    </div>
                    <p className="truncate text-xs text-slate-500" title={run.scope}>
                      {run.scope}
                    </p>
                    {run.summaryLine ? (
                      <p className="text-sm text-slate-800">{run.summaryLine}</p>
                    ) : null}
                    {run.error ? (
                      <p className="text-xs text-rose-700" title={run.error}>
                        {run.error.length > 160 ? `${run.error.slice(0, 160)}…` : run.error}
                      </p>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
