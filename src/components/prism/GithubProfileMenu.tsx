"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

type Connection = { status: "none" } | { status: "active" | "needs_reconnect"; githubLogin: string };
type Loaded = { configured: boolean; connection: Connection };

// A plain anchor on purpose: the route answers with a redirect to github.com, which a client-side <Link> must not try to prefetch.
const CONNECT_HREF = `/api/prism/docs/connect?next=${encodeURIComponent("/prism/docs")}`; // back to GitHub Docs, which shows the "linked" notice
const btn = "inline-block rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500";

/**
 * The profile block at the bottom of the sidebar. Opening it shows this person's own GitHub link (the one place to link, reconnect or disconnect): GitHub Docs
 * then lists what that account can read. It asks the server when it is opened, so the sidebar costs nothing until then. Nothing secret is involved:
 * the answer carries a login, never a token.
 */
export default function GithubProfileMenu({ userName }: { userName: string }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ bottom: number; left: number; maxHeight: number } | null>(null);

  async function load() {
    try {
      const res = await fetch("/api/prism/docs/connection", { cache: "no-store" });
      if (!res.ok) throw new Error();
      setData((await res.json()) as Loaded);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }

  useEffect(() => {
    if (!open) return;
    // The panel is portalled to <body> (so no ancestor's overflow, stacking context or sticky positioning can clip or cover it) and placed from the
    // button's rectangle: it opens upward, because the profile block sits at the bottom of the sidebar. Kept inside the window on every side.
    const place = () => {
      const r = box.current?.getBoundingClientRect();
      if (!r) return;
      const w = Math.min(320, window.innerWidth - 32);
      // Never lower than 16 px from the window's bottom, never so high that less than 120 px of height is left; its height is whatever room remains.
      const bottom = Math.min(Math.max(16, window.innerHeight - r.top + 8), Math.max(16, window.innerHeight - 136));
      setPos({ bottom, left: Math.max(16, Math.min(r.left, window.innerWidth - w - 16)), maxHeight: window.innerHeight - bottom - 16 });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && !panel.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  async function disconnect() {
    setBusy(true);
    try {
      await fetch("/api/prism/docs/connection", { method: "DELETE" });
    } finally {
      await load();
      setBusy(false);
    }
  }

  const conn = data?.connection;
  return (
    <div ref={box} className="relative mt-auto border-t border-slate-200 pt-3 max-lg:mt-4">
      <button type="button" aria-expanded={open} aria-label={`${userName}: GitHub account`} title={userName}
        onClick={() => { setOpen((o) => !o); if (!open) void load(); }}
        className="flex w-full items-center gap-2.5 rounded-lg px-1 py-1 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 sb-collapsed:justify-center sb-collapsed:px-0">
        <span aria-hidden="true" className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-indigo-600 to-violet-600 text-sm font-semibold text-white sb-collapsed:flex">{userName.trim().charAt(0).toUpperCase()}</span>
        <p className="truncate text-sm font-medium text-slate-700 sb-collapsed:sr-only">{userName}</p>
      </button>
      {open && pos && createPortal(
        <div ref={panel} role="region" aria-label="GitHub account" style={{ bottom: pos.bottom, left: pos.left, maxHeight: pos.maxHeight }} className="fixed z-[2147483000] w-80 max-w-[calc(100vw-2rem)] space-y-3 overflow-auto rounded-xl border border-slate-200 bg-white p-4 shadow-xl">
          <h2 className="text-base font-semibold text-slate-900">GitHub</h2>
          <p className="text-sm text-slate-600">
            Link your own GitHub account and GitHub Docs shows the Markdown documents of the repositories <em>you</em> can read. PRISM only reads: it never changes anything on GitHub.
          </p>
          {failed ? (
            <p role="alert" className="text-sm text-red-700">Could not load your GitHub link. Close this and try again.</p>
          ) : !data ? (
            <p className="text-sm text-slate-500">Loading…</p>
          ) : !data.configured ? (
            <p className="text-sm text-slate-600">GitHub Docs isn&apos;t available yet. Ask your administrator to finish setting up this integration.</p>
          ) : !conn || conn.status === "none" ? (
            <a href={CONNECT_HREF} className={btn}>Link GitHub account</a>
          ) : (
            <div className="space-y-3">
              <p className="text-sm text-slate-800">
                {conn.status === "active" ? "Linked as " : "Link expired or revoked for "}
                <strong>@{conn.githubLogin}</strong>.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {conn.status === "needs_reconnect" && <a href={CONNECT_HREF} className={btn}>Reconnect GitHub</a>}
                {conn.status === "active" && <Link href="/prism/docs" onClick={() => setOpen(false)} className={btn}>Open GitHub Docs</Link>}
                <button type="button" onClick={() => void disconnect()} disabled={busy}
                  className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
                  Disconnect GitHub
                </button>
              </div>
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
