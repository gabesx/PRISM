"use client";

import { useEffect, useId, useState } from "react";
import { clampActive, comboKey, initialCombo, optionId, type ComboState } from "./combobox";

export type Person = { id: number; name: string; squad: string | null };
export type PeopleStatus = "idle" | "loading" | "error" | "ok";

export const DEBOUNCE_MS = 250;
const input = "w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sky-600";

/** The popup. Rendered only while open; shows the status line ("Searching", "No matches") instead of options when there are none. */
export function PeopleListbox({ id, people, status, active, onPick }: { id: string; people: Person[]; status: PeopleStatus; active: number; onPick: (p: Person) => void }) {
  return (
    <div className="absolute z-10 mt-1 max-h-60 w-full overflow-auto rounded-lg border border-slate-200 bg-white shadow-md">
      <ul id={id} role="listbox" aria-label="People" className={people.length ? "py-1" : "hidden"}>
        {people.map((p, i) => (
          <li key={p.id} id={optionId(id, i)} role="option" aria-selected={i === active} className={`cursor-pointer px-2 py-1.5 text-sm ${i === active ? "bg-sky-100 text-slate-900" : "text-slate-800"}`} onMouseDown={(e) => { e.preventDefault(); onPick(p); }}>
            {p.name}{p.squad ? <span className="text-xs text-slate-500"> ({p.squad})</span> : null}
          </li>
        ))}
      </ul>
      {people.length === 0 && (
        <p role="status" className="px-2 py-1.5 text-sm text-slate-500">
          {status === "loading" ? "Searching…" : status === "error" ? "Could not search people. Try again." : "No matches"}
        </p>
      )}
    </div>
  );
}

type Props = { label: string; squad: string; value: Person | null; onChange: (p: Person | null) => void; hint?: string };

/** Searchable people picker. Shows the name, keeps the numeric id in `value`. Only people the server says the viewer may see can be listed. */
export default function PeoplePicker({ label, squad, value, onChange, hint }: Props) {
  const listId = useId();
  const inputId = `${listId}-input`;
  const [text, setText] = useState(value?.name ?? "");
  const [combo, setCombo] = useState<ComboState>(initialCombo);
  const [term, setTerm] = useState("");
  const [done, setDone] = useState<{ key: string; people: Person[] | null } | null>(null);
  const key = `${squad}\u0000${term}`;

  useEffect(() => {
    if (!combo.open) return;
    let cancelled = false;
    const t = setTimeout(() => {
      fetch(`/api/performance/forecast/people?squad=${encodeURIComponent(squad)}&q=${encodeURIComponent(term)}`, { cache: "no-store" })
        .then(async (res) => {
          const body = await res.json().catch(() => ({}));
          if (cancelled) return;
          setDone({ key, people: res.ok && body.success !== false ? ((body.people ?? []) as Person[]).slice(0, 20) : null });
          setCombo((c) => clampActive(c, res.ok ? Math.min((body.people ?? []).length, 20) : 0));
        })
        .catch(() => { if (!cancelled) setDone({ key, people: null }); });
    }, DEBOUNCE_MS);
    return () => { cancelled = true; clearTimeout(t); };
  }, [combo.open, key, squad, term]);

  const current = done?.key === key ? done : null;
  const people = current?.people ?? [];
  const status: PeopleStatus = !combo.open ? "idle" : !current ? "loading" : current.people === null ? "error" : "ok";

  const pick = (p: Person) => { setText(p.name); setTerm(""); setCombo(initialCombo); onChange(p); };

  return (
    <div className="relative text-xs font-medium text-slate-600">
      <label htmlFor={inputId}>{label}</label>
      <div className="mt-1">
        <input
          id={inputId}
          className={input}
          role="combobox"
          aria-expanded={combo.open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={combo.open && combo.active >= 0 ? optionId(listId, combo.active) : undefined}
          autoComplete="off"
          value={text}
          placeholder="Search by name"
          onChange={(e) => { setText(e.target.value); setTerm(e.target.value); setCombo({ open: true, active: -1 }); if (value) onChange(null); }}
          onFocus={() => setCombo((c) => ({ ...c, open: true }))}
          onBlur={() => setCombo(initialCombo)}
          onKeyDown={(e) => {
            const r = comboKey(combo, e.key, people.length);
            if (r.preventDefault) e.preventDefault();
            setCombo(r.state);
            if (r.select !== null) pick(people[r.select]);
          }}
        />
      </div>
      {combo.open && <PeopleListbox id={listId} people={people} status={status} active={combo.active} onPick={pick} />}
      <span className="mt-0.5 block font-normal text-slate-500" aria-live="polite">{value ? `Selected: ${value.name}` : (hint ?? "Choose a person from the list.")}</span>
    </div>
  );
}
