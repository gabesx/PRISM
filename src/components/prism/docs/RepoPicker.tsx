"use client";

import { useRouter } from "next/navigation";
import { Lock } from "lucide-react";
import SearchPicker from "./SearchPicker";

// A searchable repository picker. Choosing another repository always goes to that repository's own page, with no document and no folder: the
// open document is cleared. The list is only the caller's own repositories (the server decided that); nothing here can widen it.
export type PickerRepo = { id: string; fullName: string };

export default function RepoPicker({ repositories, selected }: { repositories: PickerRepo[]; selected: string | null }) {
  const router = useRouter();
  const current = repositories.find((r) => r.id === selected) ?? null;
  return (
    <SearchPicker
      button={<><Lock size={14} aria-hidden="true" className="shrink-0 text-slate-400" /><span className="truncate font-mono text-xs font-semibold text-slate-900">{current ? current.fullName.split("/")[1] : "Select a repository"}</span></>}
      items={repositories.map((r) => ({ value: r.id, label: r.fullName }))}
      selected={selected}
      onChoose={(id) => router.push(`/prism/docs/${encodeURIComponent(id)}`)}
      placeholder="Filter repositories…"
      listLabel="Your repositories"
      none="No matching repositories"
    />
  );
}
