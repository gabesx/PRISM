"use client";

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronsUpDown, Search } from "lucide-react";
import { useDismiss } from "@/components/prism/useDismiss";

// A button that opens a searchable list (a combobox with a list popup): type to filter, Up / Down / Home / End to move, Enter to choose, Escape to close.
// The focus stays in the search box; the highlighted row is announced through aria-activedescendant.

export type PickerItem = { value: string; label: string; /** A muted word after the label. */ hint?: string };

/** The highlighted row after a key, or null when the key is not one that moves. */
export function moveActive(key: string, index: number, count: number): number | null {
  if (count === 0) return null;
  if (key === "ArrowDown") return (index + 1) % count;
  if (key === "ArrowUp") return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

export type SearchPickerProps = {
  /** What the button shows. */
  button: ReactNode;
  buttonLabel?: string;
  buttonClass?: string;
  items: readonly PickerItem[];
  selected: string | null;
  onChoose: (value: string) => void;
  onOpen?: () => void;
  /** Replaces the list while there is none: loading, or a failure. */
  status?: { kind: "loading" | "error"; message: string } | null;
  placeholder: string;
  listLabel: string;
  none: string;
  /** Rows drawn at once; the search narrows the rest. */
  max?: number;
  note?: string | null;
};

export default function SearchPicker({ button, buttonLabel, buttonClass = "py-2", items, selected, onChoose, onOpen, status = null, placeholder, listLabel, none, max = 100, note }: SearchPickerProps) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const close = () => { setOpen(false); setQ(""); setActive(0); };
  useDismiss({ open, onClose: close, inside: [wrap], trigger });

  const needle = q.trim().toLowerCase();
  const matches = items.filter((i) => i.label.toLowerCase().includes(needle));
  const shown = status ? [] : matches.slice(0, max);
  const optionId = (i: number) => `${listId}-${i}`;

  const choose = (value: string) => { close(); trigger.current?.focus(); onChoose(value); };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && shown[active]) { e.preventDefault(); return choose(shown[active].value); }
    const to = moveActive(e.key, active, shown.length);
    if (to === null) return;
    e.preventDefault();
    setActive(to);
    document.getElementById(optionId(to))?.scrollIntoView({ block: "nearest" });
  };

  return (
    <div ref={wrap} className="relative">
      <button ref={trigger} type="button" onClick={() => { if (open) return close(); setOpen(true); onOpen?.(); }} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined} aria-label={buttonLabel} className={`flex w-full items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-2.5 text-left shadow-sm hover:border-slate-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${buttonClass}`}>
        <span className="flex min-w-0 items-center gap-2">{button}</span>
        <ChevronsUpDown size={14} aria-hidden="true" className="shrink-0 text-slate-400" />
      </button>
      {open && (
        <div className="absolute inset-x-0 z-50 mt-1.5 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
          <div className="border-b border-slate-100 p-2">
            <div className="relative">
              <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input autoFocus role="combobox" aria-expanded={shown.length > 0} aria-controls={listId} aria-autocomplete="list" aria-activedescendant={shown[active] ? optionId(active) : undefined} value={q} onChange={(e) => { setQ(e.target.value); setActive(0); }} onKeyDown={onKeyDown} placeholder={placeholder} aria-label={placeholder.replace("…", "")} className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
          </div>
          {status ? <p role={status.kind === "error" ? "alert" : "status"} className={`px-3 py-4 text-center text-xs ${status.kind === "error" ? "text-red-700" : "text-slate-500"}`}>{status.message}</p> : (
            <>
              <ul id={listId} role="listbox" aria-label={listLabel} className="max-h-56 space-y-0.5 overflow-y-auto p-1.5">
                {shown.map((item, i) => (
                  <li key={item.value} id={optionId(i)} role="option" aria-selected={item.value === selected} onClick={() => choose(item.value)} onMouseMove={() => { if (i !== active) setActive(i); }}
                    className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 ${item.value === selected ? "bg-indigo-50 text-indigo-800" : "text-slate-700"} ${i === active ? "ring-2 ring-inset ring-indigo-500" : ""}`}>
                    <span className="truncate font-mono text-xs">{item.label}{item.hint && <span className="ml-1.5 text-[0.625rem] text-slate-500">{item.hint}</span>}</span>
                    {item.value === selected && <Check size={14} aria-hidden="true" className="shrink-0 text-indigo-600" />}
                  </li>
                ))}
              </ul>
              {matches.length === 0 && <p role="status" className="px-3 pb-4 text-center text-xs text-slate-500">{none}</p>}
              {matches.length > max && <p className="px-3 py-2 text-center text-[0.6875rem] text-slate-500">Showing the first {max}. Type to narrow the list.</p>}
              {note && <p className="px-3 py-2 text-center text-[0.6875rem] text-amber-700">{note}</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
