"use client";

import { useState } from "react";
import type { RepositoryListItem } from "@/lib/prism/repositories";
import { requestJson } from "../api";
import { SETTINGS_BUTTON_CLASS, SETTINGS_CARD_CLASS, SETTINGS_INLINE_INPUT_CLASS } from "../SettingsUi";
import type { Act } from "./useAction";

const PAGE_SIZE = 10;

/** The repositories the installation can reach: search them, onboard or disable each. */
export default function RepositoriesCard({ repos, busy, act }: { repos: RepositoryListItem[]; busy: boolean; act: Act }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const q = query.trim().toLowerCase();
  const filtered = q ? repos.filter((r) => r.fullName.toLowerCase().includes(q)) : repos;
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const cur = Math.min(page, pages);
  const shown = filtered.slice((cur - 1) * PAGE_SIZE, cur * PAGE_SIZE);
  return (
    <section className={SETTINGS_CARD_CLASS} aria-labelledby="prism-repos">
      <h2 id="prism-repos" className="text-sm font-semibold text-slate-800">
        Repositories
      </h2>
      <p className="text-sm text-slate-500 mt-1">Discovered repositories are not readable. Onboard the ones PRISM may use: everyone who signs in can then open them.</p>
      <input
        type="search"
        className={`${SETTINGS_INLINE_INPUT_CLASS} mt-3 w-full sm:w-72`}
        placeholder="Search repositories"
        aria-label="Search repositories"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setPage(1);
        }}
      />
      {filtered.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500">{repos.length === 0 ? "No repositories discovered yet." : "No repositories match your search."}</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Repositories</caption>
            <thead className="text-left text-slate-500">
              <tr>
                <th scope="col" className="py-1 pr-4 font-medium">Repository</th>
                <th scope="col" className="py-1 pr-4 font-medium">Status</th>
                <th scope="col" className="py-1 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} className="border-t border-slate-100">
                  <td className="py-1.5 pr-4">
                    {r.fullName} {r.isPrivate ? "" : "(public)"} {r.isArchived ? "(archived)" : ""}
                  </td>
                  <td className="py-1.5 pr-4">{r.status}</td>
                  <td className="py-1.5 text-right">
                    {(r.status === "discovered" || r.status === "disabled") && (
                      <button type="button" className={SETTINGS_BUTTON_CLASS} disabled={busy} onClick={() => void act(() => requestJson(`/api/prism/repositories/${r.id}`, { method: "PATCH", body: { status: "onboarded" } }), `${r.fullName} onboarded.`)}>
                        Onboard
                      </button>
                    )}
                    {r.status === "onboarded" && (
                      <button type="button" className={SETTINGS_BUTTON_CLASS} disabled={busy} onClick={() => void act(() => requestJson(`/api/prism/repositories/${r.id}`, { method: "PATCH", body: { status: "disabled" } }), `${r.fullName} disabled.`)}>
                        Disable
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {filtered.length > PAGE_SIZE && (
        <nav className="mt-3 flex items-center justify-end gap-3 text-sm text-slate-600" aria-label="Repositories pages">
          <span>
            Page {cur} of {pages} ({filtered.length} repositories)
          </span>
          <button type="button" className={SETTINGS_BUTTON_CLASS} disabled={cur <= 1} onClick={() => setPage(cur - 1)}>
            Previous
          </button>
          <button type="button" className={SETTINGS_BUTTON_CLASS} disabled={cur >= pages} onClick={() => setPage(cur + 1)}>
            Next
          </button>
        </nav>
      )}
    </section>
  );
}
