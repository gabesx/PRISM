"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";

/** Copies `text` (a code block) to the clipboard. Shows "Copied" for a moment; does nothing if the browser blocks the clipboard. */
export default function CopyButton({ text, label = "Copy code" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      aria-label={done ? "Copied" : label}
      title={done ? "Copied" : label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          /* clipboard blocked: nothing to do */
        }
      }}
      className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white/90 px-1.5 py-1 text-[0.6875rem] font-medium text-slate-600 opacity-0 shadow-sm transition hover:text-slate-900 focus:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 group-hover/code:opacity-100"
    >
      {done ? <Check size={12} aria-hidden="true" className="text-emerald-600" /> : <Copy size={12} aria-hidden="true" />}
      <span>{done ? "Copied" : "Copy"}</span>
    </button>
  );
}
