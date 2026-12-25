"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Search, X } from "lucide-react";
import { operatorValue, withOperator } from "@/lib/prism/pulls/search";
import type { Facets } from "@/lib/prism/pulls/list";

// Search box and filter menus of the pull request list. The filters edit the search text (the single source of truth), so a filtered view is a
// shareable URL and what the box shows is exactly what is applied. Every control has a text label.
const field = "rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500";

const REVIEWS = [["approved", "Approved"], ["changes_requested", "Changes requested"], ["commented", "Commented"], ["none", "No review"]] as const;
const CHECKS = [["failure", "Failed"], ["success", "Passed"], ["pending", "Running"], ["none", "No checks"]] as const;
const SORTS = [["", "Newest updated"], ["created-desc", "Newest created"], ["created-asc", "Oldest created"], ["updated-asc", "Least recently updated"], ["comments-desc", "Most commented"], ["comments-asc", "Least commented"]] as const;

export default function PrToolbar({ basePath, q, tab, facets }: { basePath: string; q: string; tab: "open" | "closed"; facets: Facets }) {
  const router = useRouter();
  const [text, setText] = useState(q);
  // Back, Forward and the tab links change the applied search without remounting this box: show what is applied now.
  const [applied, setApplied] = useState(q);
  if (applied !== q) {
    setApplied(q);
    setText(q);
  }
  const go = (next: string) => {
    const p = new URLSearchParams();
    if (next.trim()) p.set("q", next.trim());
    if (tab === "closed") p.set("tab", "closed");
    router.push(p.toString() ? `${basePath}?${p}` : basePath);
  };
  const pick = (key: string, value: string) => {
    const next = withOperator(text, key, value || null); // what is typed, not only what was submitted, so picking a filter never discards it
    setText(next);
    go(next);
  };
  const sel = (key: string) => operatorValue(q, key).toLowerCase();
  const select = (key: string, label: string, options: readonly (readonly [string, string])[]) => (
    <label className="flex flex-col gap-0.5 text-xs text-slate-500">
      <span>{label}</span>
      <select className={field} value={options.some(([v]) => v.toLowerCase() === sel(key)) ? options.find(([v]) => v.toLowerCase() === sel(key))![0] : ""} onChange={(e) => pick(key, e.target.value)}>
        <option value="">{key === "sort" ? "Newest updated" : "Any"}</option>
        {options.filter(([v]) => v !== "").map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="space-y-3">
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          go(text);
        }}
        className="flex items-center gap-2"
      >
        <label htmlFor="prism-search" className="sr-only">
          Search pull requests
        </label>
        <div className="relative flex-1">
          <Search size={16} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input id="prism-search" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="is:pr state:open author:@me label:bug …" maxLength={500} className={`${field} w-full pl-9 pr-9`} autoComplete="off" spellCheck={false} />
          {text && (
            <button type="button" aria-label="Clear search" onClick={() => { setText(""); go(""); }} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-500 hover:text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>
        <button type="submit" className="rounded-lg bg-[#4f46e5] px-3 py-1.5 text-sm font-medium text-white hover:bg-[#4338ca] focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2">
          Search
        </button>
      </form>
      <div className="flex flex-wrap items-end gap-3">
        {facets.repositories.length > 1 && select("repo", "Repository", facets.repositories.map((r) => [r.fullName.toLowerCase(), r.fullName] as const))}
        {select("author", "Author", [["@me", "Me"], ...facets.authors.map((a) => [a.login.toLowerCase(), `${a.login} (${a.count})`] as const)])}
        {select("label", "Labels", facets.labels.map((l) => [l.name, `${l.name} (${l.count})`] as const))}
        {select("review", "Reviews", REVIEWS)}
        {select("checks", "Checks", CHECKS)}
        {select("assignee", "Assignee", [["@me", "Me"], ...facets.assignees.map((a) => [a.login.toLowerCase(), `${a.login} (${a.count})`] as const)])}
        {select("done-by", "Done by", [["@me", "Me"], ["none", "Not set (the author)"], ...facets.executors.map((x) => [x.name, `${x.name} (${x.count})`] as const)])}
        {select("sort", "Sort", SORTS)}
      </div>
    </div>
  );
}
