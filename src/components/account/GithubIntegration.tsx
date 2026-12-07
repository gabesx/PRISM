import Link from "next/link";
import DisconnectButton from "@/components/prism/docs/DisconnectButton";
import { INTEGRATIONS_PATH } from "@/lib/prism/docs/oauthCookie";
import type { ConnectionState } from "@/lib/prism/docs/connection";

const ERRORS: Record<string, string> = {
  state: "The connection attempt expired or did not match this browser. Try again.",
  denied: "GitHub authorization was cancelled.",
  not_configured: "GitHub Docs is not set up yet. An administrator must configure it.",
  disabled: "Linking GitHub accounts is switched off right now.",
  github_account_in_use: "That GitHub account is already linked to another PRISM user.",
  exchange_failed: "GitHub could not complete the link. Try again.",
};

const btn = "inline-block rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500";

/**
 * My account > Integrations > GitHub. The one place a person links their own GitHub account; GitHub Docs then lists what that account can read.
 * Server component: the only client piece is the disconnect button. Nothing secret is passed in; `connection` carries a login and an id, never a token.
 */
export default function GithubIntegration({ configured, connection, connected, error }: { configured: boolean; connection: ConnectionState; connected: boolean; error: string | null }) {
  const notice = error ? (
    <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{ERRORS[error] ?? "Could not link GitHub."}</p>
  ) : connected ? (
    <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">GitHub linked.</p>
  ) : null;
  const connectHref = `/api/prism/docs/connect?next=${encodeURIComponent(INTEGRATIONS_PATH)}`;

  return (
    <section aria-labelledby="gh-int" className="space-y-3 rounded-xl border border-slate-200 bg-white p-6">
      <h2 id="gh-int" className="text-base font-semibold text-slate-900">GitHub</h2>
      {notice}
      <p className="text-sm text-slate-600">
        Link your own GitHub account and GitHub Docs shows the Markdown documents of the repositories <em>you</em> can read. PRISM only reads: it never changes anything on GitHub, whatever access your account has there.
      </p>
      {!configured ? (
        <p className="text-sm text-slate-600">GitHub Docs is not set up yet. An administrator can finish the setup in Settings &gt; GitHub.</p>
      ) : connection.status === "none" ? (
        // A plain anchor on purpose: the route answers with a redirect to github.com, which a client-side <Link> must not try to prefetch.
        <a href={connectHref} className={btn}>Link GitHub account</a>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-slate-800">
            {connection.status === "active" ? "Linked as " : "Link expired or revoked for "}
            <strong>@{connection.githubLogin}</strong>.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {connection.status === "needs_reconnect" && <a href={connectHref} className={btn}>Reconnect GitHub</a>}
            {connection.status === "active" && <Link href="/prism/docs" className={btn}>Open GitHub Docs</Link>}
            <DisconnectButton />
          </div>
        </div>
      )}
    </section>
  );
}
