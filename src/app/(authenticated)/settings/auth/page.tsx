import { getCurrentUser, hasPermission } from "@/lib/auth";
import { getPublicLoginConfig, passwordLoginForced, readAuthConfig } from "@/lib/config/authConfig";
import { DEFAULT_LOGIN_CONFIG } from "@/lib/branding/loginDefaults";
import { AUTH_SETTINGS_KEYS } from "@/lib/config/authSettingsKeys";
import type { AuthSettingsValues } from "@/lib/config/authSettingsForm";
import { getGoogleProviderState, googleEnableBlockers, isGoogleOperational, ssoKilled } from "@/lib/oidc/googleConfig";
import { pendingRegistrationCount } from "@/lib/registration";
import AuthSettingsForm from "@/components/AuthSettingsForm";

export const dynamic = "force-dynamic";

export default async function AuthSettingsPage({ searchParams }: { searchParams: Promise<{ google_test?: string; reason?: string }> }) {
  const user = await getCurrentUser();
  if (!user) return null;

  if (!hasPermission(user, "manage_settings")) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="text-sm text-slate-500 mt-2">
          Authentication &amp; SSO requires the <code>manage_settings</code> permission.
        </p>
      </div>
    );
  }

  const params = await searchParams;
  const [cfg, provider, blockers, operational, preview, pendingRegistrations] = await Promise.all([
    readAuthConfig(),
    getGoogleProviderState(),
    googleEnableBlockers(),
    isGoogleOperational(),
    getPublicLoginConfig().catch(() => DEFAULT_LOGIN_CONFIG),
    pendingRegistrationCount().catch(() => 0),
  ]);
  const values = Object.fromEntries(AUTH_SETTINGS_KEYS.map((k) => [k, cfg[k]])) as AuthSettingsValues;
  const testOutcome = params.google_test === "ok" || params.google_test === "failed" ? { ok: params.google_test === "ok", reason: params.reason ?? null } : null;

  return (
    <AuthSettingsForm
      initial={{ values, provider, google: { operational, enableBlockers: blockers }, overrides: { passwordLoginForced: passwordLoginForced(), ssoDisabled: ssoKilled() }, preview, testOutcome, pendingRegistrations }}
    />
  );
}
