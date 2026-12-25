import { EmptyState } from "@/components/prism/EmptyState";
import type { DocsFailure } from "@/lib/prism/docs/service";

// What GitHub Docs shows when there is no document to show: the page frame, the card, connecting, and each kind of failure.

const CONNECT_ERRORS: Record<string, string> = {
  state: "The connection attempt expired or did not match this browser. Try again.",
  denied: "GitHub authorization was cancelled.",
  not_configured: "GitHub Docs is not set up yet. An administrator must configure it.",
  disabled: "Linking GitHub accounts is switched off right now.",
  github_account_in_use: "That GitHub account is already connected to another PRISM user.",
  exchange_failed: "GitHub could not complete the connection. Try again.",
};

/** The outcome of a "Connect GitHub" round trip, from the fixed codes in the address. */
export function ConnectNotice({ error, connected }: { error: string | undefined; connected: boolean }) {
  if (error) return <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{CONNECT_ERRORS[error] ?? "Could not connect GitHub."}</p>;
  if (connected) return <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">GitHub connected.</p>;
  return null;
}

// The page for every state without the reading workspace: the same title and subtitle as the pull request pages, then the card.
export const Pad = ({ children }: { children: React.ReactNode }) => (
  <div className="space-y-4 p-4 sm:p-6 lg:px-10 lg:py-8">
    <div>
      <h1 className="text-3xl font-bold tracking-tight text-slate-900">GitHub Docs</h1>
      <p className="mt-1.5 text-base text-slate-500">Markdown Documents of your GitHub repositories</p>
    </div>
    {children}
  </div>
);

// The same card as the empty pull request list (artwork, title, text): one look for "nothing to show here yet" across the app.
export const Panel = ({ title, children }: { title: string; children?: React.ReactNode }) => <EmptyState title={title}>{children}</EmptyState>;

// A plain anchor on purpose: the connect route answers with a redirect to github.com, which a client-side <Link> must not try to prefetch.
// `next` is the page being opened, so a shared link to a document still opens it after linking (the route checks it: safeNext).
export const ConnectLink = ({ label, next }: { label: string; next: string }) => (
  <a href={`/api/prism/docs/connect?next=${encodeURIComponent(next)}`} className="inline-block rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
    {label}
  </a>
);

const TITLES: Partial<Record<DocsFailure["code"], string>> = { rate_limited: "GitHub is busy", no_org_access: "No access", too_large: "File too large" };

export function FailurePanel({ f, next, contentsHint, githubUrl }: { f: DocsFailure; next: string; contentsHint?: boolean; githubUrl?: string | null }) {
  if (f.code === "reconnect" || f.code === "not_connected") {
    return (
      <Panel title={f.code === "reconnect" ? "Reconnect GitHub" : "Connect GitHub"}>
        <p>{f.message}</p>
        <ConnectLink label={f.code === "reconnect" ? "Reconnect GitHub" : "Link GitHub account"} next={next} />
      </Panel>
    );
  }
  if (f.code === "not_found") {
    return (
      <Panel title="Not found">
        <p>This repository or document does not exist, or you no longer have access to it on GitHub.</p>
        {contentsHint && <p className="text-xs text-amber-700">If every document fails like this, the PRISM GitHub App may not have the Contents: read permission yet. An organisation owner has to approve it.</p>}
      </Panel>
    );
  }
  return (
    <Panel title={TITLES[f.code] ?? "Unavailable"}>
      <p>{f.message}</p>
      {githubUrl && <a href={githubUrl} target="_blank" rel="noopener noreferrer" className="text-indigo-700 underline">Open on GitHub</a>}
    </Panel>
  );
}
