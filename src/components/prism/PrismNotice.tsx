"use client";

import { useSecretClicks } from "./useSecretClicks";

/** A notice in the PRISM shell. With `secretHref`, seven quick clicks on the title open that page (an easter egg: nothing hints at it). */
export function PrismNotice({ title, body, secretHref }: { title: string; body: string; secretHref?: string }) {
  const onClick = useSecretClicks(secretHref ?? "/");
  return (
    <div className="max-w-xl mx-auto px-4 py-16 text-center">
      <div className="bg-white rounded-xl shadow-sm p-8">
        <h1 className="text-lg font-semibold text-slate-900" onClick={secretHref ? onClick : undefined}>{title}</h1>
        <p className="text-sm text-slate-500 mt-2">{body}</p>
      </div>
    </div>
  );
}
