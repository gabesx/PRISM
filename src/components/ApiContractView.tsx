"use client";

import { useMemo, useState } from "react";
import { SETTINGS_INPUT_CLASS, SettingsPageHeader, SettingsSectionCard, SettingsStatusBadge } from "@/components/settings/ui";
import { ACCESS_LABEL, type AccessTier, type ApiArea, type HttpMethod } from "@/lib/apiContract/types";

const METHOD_TONE: Record<HttpMethod, string> = {
  GET: "bg-sky-50 text-sky-700 border-sky-200",
  POST: "bg-emerald-50 text-emerald-700 border-emerald-200",
  PUT: "bg-amber-50 text-amber-800 border-amber-200",
  PATCH: "bg-amber-50 text-amber-800 border-amber-200",
  DELETE: "bg-red-50 text-red-700 border-red-200",
};

export default function ApiContractView({ areas }: { areas: readonly ApiArea[] }) {
  const [query, setQuery] = useState("");
  const [access, setAccess] = useState<AccessTier | "">("");
  const [writesOnly, setWritesOnly] = useState(false);

  const total = useMemo(() => areas.reduce((n, a) => n + a.endpoints.length, 0), [areas]);
  const tiers = useMemo(() => [...new Set(areas.flatMap((a) => a.endpoints.map((e) => e.access)))], [areas]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return areas
      .map((area) => ({
        ...area,
        endpoints: area.endpoints.filter((e) => {
          if (access && e.access !== access) return false;
          if (writesOnly && e.method === "GET") return false;
          if (!q) return true;
          return [e.method, e.path, e.summary, e.access, ACCESS_LABEL[e.access], ...e.restrictions, ...(e.inputs ?? []), e.deniedAs ?? "", area.label].join(" ").toLowerCase().includes(q);
        }),
      }))
      .filter((a) => a.endpoints.length > 0);
  }, [areas, query, access, writesOnly]);
  const shown = visible.reduce((n, a) => n + a.endpoints.length, 0);

  return (
    <div className="space-y-6">
      <SettingsPageHeader title="API Contract" badge={`${total} endpoints`}>
        Every HTTP endpoint the app exposes, what it does and who may call it, with the restrictions the code enforces. This is documentation of the
        server-side checks, not a way to change them: access is decided by the routes themselves and by Roles &amp; Access.
      </SettingsPageHeader>

      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-[16rem] flex-1 text-xs font-medium text-slate-600">
          Search
          <input className={`${SETTINGS_INPUT_CLASS} mt-1`} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Path, method, permission, restriction…" />
        </label>
        <label className="text-xs font-medium text-slate-600">
          Who may call
          <select className={`${SETTINGS_INPUT_CLASS} mt-1`} value={access} onChange={(e) => setAccess(e.target.value as AccessTier | "")}>
            <option value="">Anyone listed</option>
            {tiers.map((t) => (
              <option key={t} value={t}>
                {ACCESS_LABEL[t]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 pb-2 text-sm text-slate-700">
          <input type="checkbox" className="h-4 w-4 rounded border-slate-300" checked={writesOnly} onChange={(e) => setWritesOnly(e.target.checked)} />
          Changes data only
        </label>
        <p className="pb-2 text-xs text-slate-500" aria-live="polite">
          Showing {shown} of {total}
        </p>
      </div>

      {visible.length === 0 && <p className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">No endpoint matches.</p>}

      {visible.map((area) => (
        <SettingsSectionCard key={area.id} title={area.label} badge={<SettingsStatusBadge>{area.endpoints.length}</SettingsStatusBadge>}>
          <p className="mb-4 text-sm text-slate-600">{area.blurb}</p>
          <ul className="divide-y divide-slate-100">
            {area.endpoints.map((e) => (
              <li key={`${e.method} ${e.path}`} className="py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`rounded border px-1.5 py-0.5 font-mono text-[11px] font-bold ${METHOD_TONE[e.method]}`}>{e.method}</span>
                  <code className="break-all text-sm font-medium text-slate-900">{e.path}</code>
                  <SettingsStatusBadge tone={e.access === "public" ? "warning" : "neutral"}>{ACCESS_LABEL[e.access]}</SettingsStatusBadge>
                </div>
                <p className="mt-1 text-sm text-slate-700">{e.summary}</p>
                {e.inputs && e.inputs.length > 0 && (
                  <p className="mt-1 text-xs text-slate-500">
                    <span className="font-semibold text-slate-600">Inputs: </span>
                    {e.inputs.join(" · ")}
                  </p>
                )}
                {e.restrictions.length > 0 && (
                  <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-slate-600">
                    {e.restrictions.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                )}
                {e.deniedAs && (
                  <p className="mt-1 text-xs text-slate-500">
                    <span className="font-semibold text-slate-600">Otherwise: </span>
                    {e.deniedAs}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </SettingsSectionCard>
      ))}
    </div>
  );
}
