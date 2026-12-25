import type { ReactNode } from "react";
import { Info, Lightbulb, MessageSquareWarning, OctagonAlert, TriangleAlert } from "lucide-react";

const CALLOUTS: Record<string, { label: string; icon: typeof Info; box: string; title: string }> = {
  note: { label: "Note", icon: Info, box: "border-sky-500 bg-sky-50", title: "text-sky-800" },
  tip: { label: "Tip", icon: Lightbulb, box: "border-emerald-500 bg-emerald-50", title: "text-emerald-800" },
  important: { label: "Important", icon: MessageSquareWarning, box: "border-violet-500 bg-violet-50", title: "text-violet-800" },
  warning: { label: "Warning", icon: TriangleAlert, box: "border-amber-500 bg-amber-50", title: "text-amber-800" },
  caution: { label: "Caution", icon: OctagonAlert, box: "border-red-500 bg-red-50", title: "text-red-800" },
};

/** A quote, or the labelled callout that "> [!NOTE]" (and TIP, IMPORTANT, WARNING, CAUTION) asks for. */
export default function Callout({ kind, children }: { kind: string; children?: ReactNode }) {
  const style = CALLOUTS[kind];
  if (!style) return <blockquote className="my-3 border-l-4 border-slate-300 pl-4 text-slate-600">{children}</blockquote>;
  const Icon = style.icon;
  return (
    <aside role="note" aria-label={style.label} className={`my-4 rounded-lg border-l-4 px-4 py-2.5 ${style.box}`}>
      <p className={`mb-1 flex items-center gap-1.5 text-sm font-semibold ${style.title}`}><Icon size={16} aria-hidden="true" />{style.label}</p>
      <div className="text-slate-800 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">{children}</div>
    </aside>
  );
}
