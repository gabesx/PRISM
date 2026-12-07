import Link from "next/link";
import type { DocsSetupStatus } from "@/lib/prism/docs/status";

// Read-only GitHub Docs setup status, shown on Settings > GitHub next to the two fields that configure it. Words, not colour alone. It receives only
// what status.ts returns (fixed codes and sentences, a public callback URL, a count): no secret and no decryption detail can reach this markup.

const badge = "rounded-full px-2.5 py-0.5 text-xs font-medium";

export default function GithubDocsStatus({ status }: { status: DocsSetupStatus }) {
  return (
    <section aria-labelledby="github-docs-status" className="bg-white rounded-xl shadow-sm p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="github-docs-status" className="font-semibold text-slate-900">GitHub Docs status</h2>
        <span className={`${badge} ${status.ready ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}>{status.ready ? "Ready to connect" : "Setup needed"}</span>
      </div>
      <p className="mt-1 text-sm text-slate-500">
        PRISM &gt; <Link href="/prism/docs" className="text-indigo-700 underline">GitHub Docs</Link> reads each person&apos;s repositories with their own GitHub access. Configure it with the two fields in &quot;GitHub Docs (PRISM GitHub App)&quot; on this tab; there is no other place to do so.
      </p>
      <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-slate-500">Client ID</dt>
          <dd>{status.clientId === "set" ? "saved" : status.clientId === "invalid" ? "saved, but not valid" : "not saved"}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Client secret</dt>
          <dd>{status.clientSecret === "set" ? "saved (encrypted)" : status.clientSecret === "unreadable" ? "saved, but cannot be read" : "not saved"}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Linked accounts</dt>
          <dd>{status.linkedAccounts}</dd>
        </div>
      </dl>
      {status.issues.length > 0 && (
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-slate-700">
          {status.issues.map((i) => (
            <li key={i.code}>{i.message}</li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-slate-500">
        Callback URL to register on the GitHub App:{" "}
        {status.callbackUrl ? <code className="rounded bg-slate-100 px-1 py-0.5">{status.callbackUrl}</code> : <span>cannot be built yet (see above)</span>}
      </p>
      <p className="mt-1 text-xs text-slate-500">Linked accounts counts people who have connected their own GitHub account; zero is normal until someone does. The credentials are proven by the first successful Connect GitHub.</p>
    </section>
  );
}
