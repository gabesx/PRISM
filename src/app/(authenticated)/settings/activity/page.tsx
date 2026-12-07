import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { todayStr } from "@/lib/performance/dates";
import { ACTIVITY_NOTICE } from "@/lib/activity/notice";
import { isActivityLogEnabled, loadActivityView, normalizeActivityRange } from "@/lib/activity/store";
import ActivityLogToggle from "@/components/ActivityLogToggle";

export const dynamic = "force-dynamic";

const TIMEZONE = process.env.APP_TIMEZONE ?? "Asia/Jakarta";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

function formatMs(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

const dayOf = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TIMEZONE });
const timeOf = (d: Date) => d.toLocaleTimeString("en-GB", { timeZone: TIMEZONE, hour: "2-digit", minute: "2-digit", second: "2-digit" });

export default async function ActivityPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getCurrentUser();
  if (!user) return null;

  const query = await searchParams;
  const isAdmin = user.role === "admin";
  const range = normalizeActivityRange(first(query.from), first(query.to), todayStr());
  const requested = Number(first(query.user));
  const [enabled, view, people] = await Promise.all([
    isActivityLogEnabled(),
    loadActivityView(user, { userId: Number.isInteger(requested) && requested > 0 ? requested : null, ...range }),
    isAdmin
      ? prisma.user.findMany({ select: { id: true, name: true, deletedAt: true }, orderBy: { name: "asc" } })
      : Promise.resolve([]),
  ]);

  const days = new Map<string, Map<string, typeof view.timeline>>();
  for (const row of view.timeline) {
    const day = dayOf(row.enteredAt);
    const sessions = days.get(day) ?? new Map();
    sessions.set(row.sessionId, [...(sessions.get(row.sessionId) ?? []), row]);
    days.set(day, sessions);
  }

  const inputCls = "rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900";

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">{isAdmin ? "Activity log" : "My activity"}</h1>
        <div className="mt-2 space-y-1 text-sm text-slate-500">
          {ACTIVITY_NOTICE.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
        </div>
      </div>

      <section className="bg-white rounded-xl shadow-sm p-6 space-y-3">
        {isAdmin ? (
          <ActivityLogToggle enabled={enabled} />
        ) : (
          <p className="text-sm text-slate-700">{enabled ? "Logging is on." : "Logging is off."}</p>
        )}
        {!enabled && (
          <p className="text-sm text-amber-700">
            Activity logging is currently off. Nothing new is being recorded; existing entries are kept until they are 90 days old.
          </p>
        )}
      </section>

      <form method="get" className="bg-white rounded-xl shadow-sm p-6 flex flex-wrap items-end gap-3">
        {isAdmin && (
          <label className="text-sm text-slate-700">
            <span className="block mb-1">User</span>
            <select name="user" defaultValue={view.userId ?? ""} className={inputCls}>
              <option value="">Everyone</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.deletedAt ? " (deleted)" : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="text-sm text-slate-700">
          <span className="block mb-1">From</span>
          <input type="date" name="from" defaultValue={range.from} className={inputCls} />
        </label>
        <label className="text-sm text-slate-700">
          <span className="block mb-1">To</span>
          <input type="date" name="to" defaultValue={range.to} className={inputCls} />
        </label>
        <button type="submit" className="rounded-lg bg-slate-900 px-4 py-1.5 text-sm font-medium text-white">
          Apply
        </button>
      </form>

      <section className="bg-white rounded-xl shadow-sm p-6">
        <h2 className="text-sm font-semibold text-slate-900 uppercase tracking-wide mb-4">Most-visited pages</h2>
        {view.pages.length === 0 ? (
          <p className="text-sm text-slate-500">No activity in this range.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-slate-500">
                <th className="py-1 font-medium">Page</th>
                <th className="py-1 font-medium text-right">Visits</th>
                {view.userId === null && <th className="py-1 font-medium text-right">Users</th>}
                <th className="py-1 font-medium text-right">Total time</th>
                <th className="py-1 font-medium text-right">Average</th>
              </tr>
            </thead>
            <tbody>
              {view.pages.map((p) => (
                <tr key={p.route} className="border-t border-slate-100">
                  <td className="py-1.5 font-mono text-slate-900">{p.route}</td>
                  <td className="py-1.5 text-right">{p.visits}</td>
                  {view.userId === null && <td className="py-1.5 text-right">{p.users}</td>}
                  <td className="py-1.5 text-right">{formatMs(p.totalMs)}</td>
                  <td className="py-1.5 text-right">{formatMs(p.totalMs / p.visits)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="bg-white rounded-xl shadow-sm p-6 space-y-4">
        <h2 className="text-sm font-semibold text-slate-900 uppercase tracking-wide">Timeline</h2>
        {view.userId === null ? (
          <p className="text-sm text-slate-500">Select a user to see their timeline.</p>
        ) : view.timeline.length === 0 ? (
          <p className="text-sm text-slate-500">No activity in this range.</p>
        ) : (
          [...days].map(([day, sessions]) => (
            <div key={day}>
              <h3 className="text-sm font-medium text-slate-900">{day}</h3>
              {[...sessions].map(([sessionId, rows]) => (
                <div key={sessionId} className="mt-2 ml-3 border-l border-slate-200 pl-3">
                  <p className="text-xs text-slate-400">Session {sessionId.slice(0, 8)}</p>
                  <ul className="text-sm">
                    {rows.map((r) => (
                      <li key={r.id} className="flex gap-3 py-0.5">
                        <span className="w-20 text-slate-500 tabular-nums">{timeOf(r.enteredAt)}</span>
                        <span className="font-mono text-slate-900">
                          {r.route}
                          {r.targetJiraUserId !== null && <span className="text-slate-500"> #{r.targetJiraUserId}</span>}
                        </span>
                        <span className="ml-auto text-slate-600 tabular-nums">{formatMs(r.durationMs)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ))
        )}
      </section>
    </div>
  );
}
