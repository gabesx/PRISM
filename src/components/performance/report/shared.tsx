import type { ReactNode } from "react";

// Styles and the page header shared by the Test Report Completion list and its editor.

export const CARD = "rounded-xl bg-white shadow-sm";
export const BUTTON = "rounded-full border border-slate-300 px-3 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50";
export const BUTTON_PRIMARY =
  "rounded-full border border-slate-900 bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-700 disabled:opacity-50";
export const FACT_LABEL = "text-xs font-semibold uppercase tracking-wide text-slate-500";
export const SELECT =
  "rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-400";

export function PageHeader({ title, description, actions }: { title: string; description: string; actions?: ReactNode }) {
  return (
    <div className={`${CARD} px-6 py-5`}>
      <div className="mb-1 text-xs text-slate-500">Quality assurance</div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">{title}</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-500">{description}</p>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}
