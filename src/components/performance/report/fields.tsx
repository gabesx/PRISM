"use client";

import { useState, type ReactNode } from "react";
import { parsePastedRows, type ReportSections } from "@/lib/performance/testReportSections";

export const BUTTON = "rounded-full border border-slate-300 px-3 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50";
export const FIELD =
  "w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-400";
export const LABEL = "text-xs font-semibold uppercase tracking-wide text-slate-500";
export const TH = "px-2 py-1.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500";
export const SUBHEAD = "text-sm font-semibold text-slate-900";

/** What every section body receives: the whole draft and a way to change part of it. */
export type SectionProps = { report: ReportSections; update: (patch: Partial<ReportSections>) => void };

const toLines = (items: string[]) => items.join("\n");
const fromLines = (value: string) =>
  value
    .split("\n")
    .map((line) => line.replace(/^\s*[-*•]\s*/, "").trim())
    .filter(Boolean);

/** One item per line. Keeps the raw text locally so Enter and blank lines work while typing; the parent gets the parsed list. */
export function LinesField({
  label,
  value,
  onChange,
  placeholder,
  rows = 5,
}: {
  label?: string;
  value: string[];
  onChange: (items: string[]) => void;
  placeholder?: string;
  rows?: number;
}) {
  const [raw, setRaw] = useState(toLines(value));
  return (
    <label className="block space-y-1">
      {label && <span className={LABEL}>{label} (one per line)</span>}
      <textarea
        className={FIELD}
        rows={rows}
        value={raw}
        placeholder={placeholder}
        onChange={(e) => {
          setRaw(e.target.value);
          onChange(fromLines(e.target.value));
        }}
      />
    </label>
  );
}

export function TextField({
  label,
  value,
  onChange,
  placeholder,
  rows = 4,
}: {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  rows?: number;
}) {
  return (
    <label className="block space-y-1">
      {label && <span className={LABEL}>{label}</span>}
      <textarea className={FIELD} rows={rows} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

export function Intro({ children }: { children: ReactNode }) {
  return <p className="mt-3 max-w-3xl text-sm text-slate-500">{children}</p>;
}

/** A small collapsible box for pasting rows from a spreadsheet: "date, a, b" per line, a header line is skipped. */
export function PasteRows({ columns, example, onRows }: { columns: number; example: string; onRows: (rows: string[][]) => void }) {
  const [raw, setRaw] = useState("");
  const [note, setNote] = useState<string | null>(null);
  return (
    <details className="rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2">
      <summary className="cursor-pointer text-xs font-medium text-slate-600">Paste rows from a spreadsheet</summary>
      <div className="mt-2 space-y-2">
        <textarea
          className={FIELD}
          rows={4}
          value={raw}
          placeholder={example}
          onChange={(e) => {
            setRaw(e.target.value);
            setNote(null);
          }}
        />
        <div className="flex items-center gap-3">
          <button
            type="button"
            className={BUTTON}
            disabled={!raw.trim()}
            onClick={() => {
              const { rows, skipped } = parsePastedRows(raw, columns);
              if (rows.length > 0) {
                onRows(rows);
                setRaw("");
              }
              setNote(
                rows.length === 0
                  ? "No rows found. Each line needs a date as YYYY-MM-DD first."
                  : `Added ${rows.length} ${rows.length === 1 ? "row" : "rows"}${skipped ? `, skipped ${skipped}` : ""}.`
              );
            }}
          >
            Add rows
          </button>
          {note && <span className="text-xs text-slate-500">{note}</span>}
        </div>
      </div>
    </details>
  );
}

/** Whole non-negative number from an input; blank or junk is 0. */
export const toCount = (value: string) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
