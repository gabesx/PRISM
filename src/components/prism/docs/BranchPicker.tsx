"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { GitBranch } from "lucide-react";
import { branchHref, refLabel } from "./refLabel";
import SearchPicker from "./SearchPicker";

// A searchable branch picker. The list is fetched when it is first opened, with the caller's own GitHub token (server side), so it only holds branches
// they can already see. Choosing a branch keeps the open document: when it does not exist there, the page says so beside that branch's files.

export default function BranchPicker({ repoId, current, defaultBranch, path }: { repoId: string; current: string; defaultBranch: string; /** The document asked for, if any. */ path: string | null }) {
  const router = useRouter();
  const [list, setList] = useState<{ branches: string[]; complete: boolean } | "loading" | "error">("loading");
  const asked = useRef(false);

  async function load() {
    if (asked.current) return;
    asked.current = true;
    setList("loading");
    try {
      const res = await fetch(`/api/prism/docs/branches?repositoryId=${encodeURIComponent(repoId)}`, { cache: "no-store" });
      const b = (await res.json()) as { branches?: string[]; complete?: boolean };
      if (!res.ok || !Array.isArray(b.branches)) throw new Error("bad");
      setList({ branches: b.branches, complete: b.complete !== false });
    } catch {
      asked.current = false;
      setList("error");
    }
  }

  const branches = typeof list === "string" ? [] : list.branches;
  return (
    <SearchPicker
      button={<><GitBranch size={14} aria-hidden="true" className="shrink-0 text-slate-400" /><span className="truncate font-mono text-xs text-slate-700">{refLabel(current)}</span></>}
      buttonLabel={`Branch: ${refLabel(current)}`}
      buttonClass="py-1.5"
      items={branches.map((b) => ({ value: b, label: b, ...(b === defaultBranch ? { hint: "default" } : {}) }))}
      selected={current}
      onOpen={() => void load()}
      onChoose={(name) => router.push(branchHref(repoId, path, name === defaultBranch ? null : name))}
      status={list === "loading" ? { kind: "loading", message: "Loading branches…" } : list === "error" ? { kind: "error", message: "Could not load the branches. Close and try again." } : null}
      placeholder="Filter branches…"
      listLabel="Branches"
      none="No matching branches"
      note={typeof list !== "string" && !list.complete ? `Only the first ${branches.length} branches are listed.` : null}
    />
  );
}
