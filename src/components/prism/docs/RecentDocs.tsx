import Link from "next/link";
import type { DocEntry } from "@/lib/prism/docs/entries";
import { currentTime, timeAgo } from "@/lib/prism/time";
import { refLabel } from "./refLabel";

const SHOWN = 12;

function List({ title, items, now }: { title: string; items: DocEntry[]; now: number }) {
  if (!items.length) return null;
  return (
    <section aria-label={title} className="rounded-xl border border-slate-200 bg-white">
      <h2 className="border-b border-slate-100 px-4 py-2.5 text-sm font-semibold text-slate-900">{title}</h2>
      <ul>
        {items.map((d) => (
          <li key={d.href} className="border-b border-slate-100 last:border-0">
            <Link prefetch={false} href={d.href} className="flex flex-wrap items-baseline justify-between gap-x-3 px-4 py-2.5 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500">
              <span className="min-w-0 break-all font-mono text-xs font-semibold text-indigo-700">{d.path}</span>
              <span className="text-[0.6875rem] text-slate-500">{d.repoFullName.split("/")[1] ?? d.repoFullName}{d.ref ? ` · ${refLabel(d.ref)}` : ""} · {timeAgo(d.openedAt, now)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The start page's lists of this person's own pinned and recently opened documents. Nothing when there are none. */
export default function RecentDocs({ items }: { items: DocEntry[] }) {
  const now = currentTime();
  return (
    <div className="mt-6 space-y-4 text-left empty:hidden">
      <List title="Pinned documents" items={items.filter((i) => i.pinned)} now={now} />
      <List title="Recently opened" items={items.filter((i) => !i.pinned).slice(0, SHOWN)} now={now} />
    </div>
  );
}
