"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { requestJson, type ApiResult } from "./api";
import { placeAbove } from "./popoverPlacement";
import SidebarPopover from "./SidebarPopover";

type Connection = { status: "none" } | { status: "active" | "needs_reconnect"; githubLogin: string };
type Loaded = { configured: boolean; connection: Connection };

// A plain anchor on purpose: the route answers with a redirect to github.com, which a client-side <Link> must not try to prefetch.
const CONNECT_HREF = `/api/prism/docs/connect?next=${encodeURIComponent("/prism/docs")}`; // back to GitHub Docs, which shows the "linked" notice
const btn = "inline-block rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500";

type DisconnectAnswer = { disconnected?: boolean; revoked?: boolean };
/** What to say after Disconnect. The link can be gone here while GitHub did not confirm that it dropped the authorization. */
export function disconnectNotice(r: ApiResult<DisconnectAnswer>): { ok: boolean; text: string } {
  if (!r.ok) return { ok: false, text: r.message };
  if (r.data.disconnected && r.data.revoked === false) return { ok: true, text: "Unlinked here. GitHub could not confirm that the access was revoked; you can remove it in your GitHub settings." };
  return { ok: true, text: "Your GitHub account is no longer linked." };
}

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
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null); // how the last Disconnect went
  const button = useRef<HTMLButtonElement | null>(null);

  async function load() {
    const r = await requestJson<Loaded>("/api/prism/docs/connection");
    if (r.ok) setData(r.data);
    setFailed(!r.ok);
  }

  async function disconnect() {
    setBusy(true);
    setNotice(null);
    const r = await requestJson<DisconnectAnswer>("/api/prism/docs/connection", { method: "DELETE", fallback: "Could not disconnect. Try again." });
    setNotice(disconnectNotice(r));
    await load();
    setBusy(false);
    button.current?.focus(); // the Disconnect button is gone once the account is unlinked: do not lose the focus with it
  }

  const conn = data?.connection;
  return (
    <div className="relative mt-auto border-t border-slate-200 pt-3 max-lg:mt-4">
      <button ref={button} type="button" aria-expanded={open} aria-label={`${userName}: GitHub account`} title={userName}
        onClick={() => { setOpen((o) => !o); if (!open) { setNotice(null); void load(); } }}
        className="flex w-full items-center gap-2.5 rounded-lg px-1 py-1 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 sb-collapsed:justify-center sb-collapsed:px-0">
        <span aria-hidden="true" className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-indigo-600 to-[#7f22fe] text-sm font-semibold text-white sb-collapsed:flex">{userName.trim().charAt(0).toUpperCase()}</span>
        <p className="truncate text-sm font-medium text-slate-700 sb-collapsed:sr-only">{userName}</p>
      </button>
      <SidebarPopover open={open} onClose={() => setOpen(false)} trigger={button} label="GitHub account" place={(r, win) => placeAbove(r, win, 320)} className="w-80 space-y-3 overflow-auto p-4">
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
        <p role="status" className={`text-sm ${notice && !notice.ok ? "text-red-700" : "text-slate-700"}`}>{notice?.text}</p>
      </SidebarPopover>
    </div>
  );
}
