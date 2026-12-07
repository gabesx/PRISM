/** Folder-and-magnifier artwork for empty states. Decorative: hidden from assistive technology. */
function EmptyArt() {
  return (
    <svg viewBox="0 0 220 200" aria-hidden="true" focusable="false" className="h-40 w-44 shrink-0 sm:h-44 sm:w-48">
      <defs>
        <linearGradient id="es-back" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#6366f1" /><stop offset="1" stopColor="#4338ca" /></linearGradient>
        <linearGradient id="es-front" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#a5b4fc" stopOpacity=".95" /><stop offset="1" stopColor="#6d5df0" stopOpacity=".85" /></linearGradient>
        <linearGradient id="es-lens" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#c4b5fd" stopOpacity=".55" /><stop offset="1" stopColor="#38bdf8" stopOpacity=".25" /></linearGradient>
      </defs>
      <path d="M44 62a10 10 0 0 1 10-10h34l12 14h56a10 10 0 0 1 10 10v70a10 10 0 0 1-10 10H54a10 10 0 0 1-10-10z" fill="url(#es-back)" />
      <path d="M32 92a10 10 0 0 1 10-10h108a10 10 0 0 1 10 10l-8 62a10 10 0 0 1-10 9H52a10 10 0 0 1-10-9z" fill="url(#es-front)" />
      <circle cx="150" cy="128" r="28" fill="url(#es-lens)" stroke="#a5b4fc" strokeWidth="7" />
      <path d="m171 150 24 24" stroke="#8b7cf6" strokeWidth="9" strokeLinecap="round" />
      <g fill="none" stroke="#7c83f5" strokeWidth="2.5" strokeLinecap="round">
        <circle cx="30" cy="112" r="5" /><circle cx="30" cy="148" r="5" /><path d="M30 117v26M30 112c0-12 8-18 18-18" />
      </g>
      <g fill="#1e1b4b" stroke="#818cf8" strokeWidth="2.5">
        <circle cx="168" cy="38" r="12" /><circle cx="96" cy="176" r="11" />
      </g>
      <g fill="#c7d2fe"><circle cx="168" cy="38" r="5" /><circle cx="96" cy="176" r="4.5" /></g>
      <g fill="#22d3ee"><circle cx="196" cy="100" r="3.5" /><circle cx="118" cy="26" r="2.5" /></g>
      <g fill="#a78bfa"><circle cx="64" cy="34" r="3.5" /><circle cx="186" cy="64" r="2.5" /><circle cx="70" cy="190" r="2.5" /></g>
    </svg>
  );
}

/** A bordered, glowing card for "nothing here yet": artwork, a title and an explanation (any content). `heading` is h1 when the card is the page's main message. */
export function EmptyState({ title, children, heading: Heading = "h2" }: { title: string; children?: React.ReactNode; heading?: "h1" | "h2" }) {
  return (
    <section role="status" className="relative overflow-hidden rounded-2xl border border-indigo-200 bg-white/70 p-6 shadow-sm backdrop-blur sm:p-8 dark:border-indigo-400/40 dark:bg-slate-50/60 dark:shadow-[0_0_40px_-12px_rgba(99,102,241,0.55)]">
      <div className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-indigo-500/10 blur-3xl" aria-hidden="true" />
      <div className="relative flex flex-col items-center gap-6 sm:flex-row sm:gap-10">
        <EmptyArt />
        <div className="min-w-0 text-center sm:text-left">
          <Heading className="text-2xl font-bold tracking-tight text-slate-900">{title}</Heading>
          {children && <div className="mt-3 max-w-xl space-y-3 text-base leading-relaxed text-slate-600">{children}</div>}
        </div>
      </div>
    </section>
  );
}
