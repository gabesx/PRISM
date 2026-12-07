import { redirect } from "next/navigation";
import ActivityTracker from "@/components/ActivityTracker";
import AppHeader from "@/components/AppHeader";
import PrismFeatureGate, { PrismNotice } from "@/components/prism/PrismFeatureGate";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canRecordActivity, isActivityLogEnabled } from "@/lib/activity/store";
import { getShellBranding } from "@/lib/branding/shell";
import { buildPrismNav } from "@/lib/nav";
import { hasCapability } from "@/lib/prism/access";
import { prismEnabled } from "@/lib/prism/flags";
import { hiddenFeatureIds } from "@/lib/shellHidden";

/**
 * The PRISM shell. Every signed-in person holds `prism_access` and may open PRISM and every onboarded repository; `prism_manage` (admins) only
 * adds the integration settings.
 */
export default async function PrismLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login?session=expired");

  if (!hasCapability(user, "prism_access")) {
    return <PrismNotice title="403 — Forbidden" body="You don't have permission to open PRISM." />;
  }
  if (!(await prismEnabled())) {
    return <PrismNotice title="PRISM is switched off" body="An administrator has not turned the GitHub integration on yet." />;
  }

  const [activityEnabled, hidden, brand] = await Promise.all([isActivityLogEnabled(), hiddenFeatureIds(), getShellBranding()]);
  const prismOnlyNav = buildPrismNav({ canOpenSettings: hasCapability(user, "prism_manage"), hidden });

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col">
      <AppHeader
        userName={user.name}
        role={user.role}
        canManageSettings={hasPermission(user, "manage_settings")}
        hiddenFeatures={hidden}
        canAccessPrism
        showNotifications
        canManagePrism={hasCapability(user, "prism_manage")}
        navGroups={prismOnlyNav}
        homeHref="/prism"
        brand={{ name: brand.name, logoUrl: brand.logoUrl }}
      />
      <div className="flex-1">
        <PrismFeatureGate hidden={hidden} isAdmin={user.role === "admin"}>
          {children}
        </PrismFeatureGate>
      </div>
      {activityEnabled && canRecordActivity(user) && <ActivityTracker />}
    </div>
  );
}
