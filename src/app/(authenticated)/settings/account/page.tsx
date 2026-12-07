import { getCurrentUser, getSessionId, hasPassword, hasPermission } from "@/lib/auth";
import { findIdentityForUser } from "@/lib/identities";
import { hasRecentReauth } from "@/lib/reauth";
import { effectivePasswordEnabled, readAuthConfig } from "@/lib/config/authConfig";
import { loadRoles } from "@/lib/roles/store";
import { roleKeyOf } from "@/lib/roles/session";
import { getGoogleProviderState, isGoogleOperational } from "@/lib/oidc/googleConfig";
import ChangePasswordForm from "@/components/ChangePasswordForm";
import ConnectedAccounts from "@/components/ConnectedAccounts";
import GithubIntegration from "@/components/account/GithubIntegration";
import Link from "next/link";
import { connectionState } from "@/lib/prism/docs/connection";
import { docsScope } from "@/lib/prism/docs/service";
import { docsLinkingEnabled } from "@/lib/prism/flags";

export const dynamic = "force-dynamic";

type Search = { google_link?: string; google_reauth?: string; reason?: string; tab?: string; connected?: string; connect_error?: string };

export default async function AccountPage({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await getCurrentUser();
  if (!user) return null;
  const params = await searchParams;

  const [identity, recent, operational, cfg, roles] = await Promise.all([
    findIdentityForUser(user.id, "google"),
    getSessionId().then((id) => hasRecentReauth(id)),
    isGoogleOperational(),
    readAuthConfig(),
    loadRoles(),
  ]);
  // With email & password sign-in switched off there is no password to use, so there is nothing to change. The one exception is a person an
  // administrator has forced to set a new password: every other page is locked until they do, so the form stays for them rather than trapping them.
  const passwordSignIn = effectivePasswordEnabled(cfg);
  const showChangePassword = hasPassword(user) && (passwordSignIn || user.mustChangePassword);
  const roleKey = roleKeyOf(user);
  const roleLabel = roles.get(roleKey)?.label ?? roleKey;
  // Until Google is switched on for everyone, an administrator may connect their own account so the provider can be verified end to end.
  const adminPreview = !operational && hasPermission(user, "manage_settings") && (await getGoogleProviderState()).state === "verified";
  const outcome = params.google_link ?? params.google_reauth;
  const flash = outcome === "ok" || outcome === "failed" ? { kind: params.google_link ? ("link" as const) : ("reauth" as const), ok: outcome === "ok", reason: params.reason ?? null } : null;

  // Integrations is for people who can use GitHub Docs; the connect route enforces the same capability.
  const canLinkGithub = hasPermission(user, "prism_access") && !user.mustChangePassword && (await docsLinkingEnabled());
  const tab = params.tab === "integrations" && canLinkGithub ? "integrations" : "general";
  const github = tab === "integrations" ? { configured: (await docsScope()) !== null, connection: await connectionState(user.id) } : null;
  const tabCls = (on: boolean) => `px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${on ? "border-b-2 border-emerald-600 font-medium text-slate-900" : "text-slate-600 hover:text-slate-900"}`;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">My account</h1>
        <p className="text-sm text-slate-500 mt-1">
          Signed in as <strong>{user.name}</strong> ({user.email}). Role: <strong>{roleLabel}</strong>.
        </p>
      </div>
      {canLinkGithub && (
        <nav aria-label="My account sections" className="flex gap-2 border-b border-slate-200">
          <Link href="/settings/account" aria-current={tab === "general" ? "page" : undefined} className={tabCls(tab === "general")}>General</Link>
          <Link href="/settings/account?tab=integrations" aria-current={tab === "integrations" ? "page" : undefined} className={tabCls(tab === "integrations")}>Integrations</Link>
        </nav>
      )}
      {github && <GithubIntegration configured={github.configured} connection={github.connection} connected={params.connected === "1"} error={params.connect_error ?? null} />}
      {tab === "general" && user.mustChangePassword && (
        <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <strong>You need to set a new password first.</strong> An administrator required a password change for this account. Every
          other page, including the menu, stays unavailable until you update it below.
        </div>
      )}
      {tab === "general" && showChangePassword ? <ChangePasswordForm forced={user.mustChangePassword} /> : null}
      {tab === "general" && (operational || adminPreview || identity) && (
        <ConnectedAccounts googleAvailable={operational || adminPreview} linkedEmail={identity?.emailAtLink ?? null} hasPassword={hasPassword(user)} recentlyConfirmed={recent} flash={flash} />
      )}
    </div>
  );
}
