"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";

// A small, dependency-free modal for the trends drill-down lists. Closes on
// backdrop click or Escape; scrolls its own body when the list is long.
// `wide` is for tables with many columns (max-w-6xl instead of max-w-2xl); the default width is unchanged.
export default function ListModal({
  title,
  subtitle,
  onClose,
  wide = false,
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  wide?: boolean;
  children: React.ReactNode;
}) {
  const [exiting, setExiting] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExiting(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!exiting) return;
    const t = setTimeout(onClose, 200);
    return () => clearTimeout(t);
  }, [exiting, onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-exiting={exiting ? "true" : undefined}
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4 backdrop-blur-sm opacity-100 transition-opacity duration-200 ease-[var(--ease-out)] starting:opacity-0 data-[exiting=true]:opacity-0 sm:p-8"
      onClick={() => setExiting(true)}
    >
      <div
        data-exiting={exiting ? "true" : undefined}
        className={`mt-8 w-full ${wide ? "max-w-6xl" : "max-w-2xl"} scale-100 rounded-2xl bg-white opacity-100 shadow-xl transition-[opacity,transform] duration-200 ease-[var(--ease-out)] starting:scale-[0.97] starting:opacity-0 data-[exiting=true]:scale-[0.97] data-[exiting=true]:opacity-0`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-6 py-4">
          <div>
            <h2 className="font-semibold text-slate-900">{title}</h2>
            {subtitle && <p className="text-xs text-slate-500">{subtitle}</p>}
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={() => setExiting(true)}
            className="-mr-2 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
        <div className="max-h-[70vh] overflow-y-auto px-6 py-4">{children}</div>
      </div>
    </div>
  );
}
