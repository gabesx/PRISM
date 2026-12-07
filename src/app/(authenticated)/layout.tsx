import { redirect } from "next/navigation";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canRecordActivity, isActivityLogEnabled } from "@/lib/activity/store";
import ActivityTracker from "@/components/ActivityTracker";
import AppHeader from "@/components/AppHeader";
import FeatureGate from "@/components/FeatureGate";
import { canSeePrism, hasCapability } from "@/lib/prism/access";
import { getShellBranding } from "@/lib/branding/shell";
import { hiddenFeatureIds } from "@/lib/shellHidden";

/** Shared authenticated shell for Settings and My account. Owns AppHeader + page chrome; nested routes must not render their own header. */
export default async function AuthenticatedLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  // A valid-looking cookie with no matching active account lands here: say so, so the proxy lets the login page show
  // instead of redirecting back into the app (an endless redirect loop).
  if (!user) redirect("/login?session=expired");

  const [activityEnabled, hidden, brand] = await Promise.all([isActivityLogEnabled(), hiddenFeatureIds(), getShellBranding()]);

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col">
      <AppHeader
        userName={user.name}
        role={user.role}
        canManageSettings={hasPermission(user, "manage_settings")}
        hiddenFeatures={hidden}
        brand={{ name: brand.name, logoUrl: brand.logoUrl }}
        canAccessPrism={canSeePrism(user)}
        showNotifications={hasCapability(user, "prism_access")}
        canManagePrism={hasCapability(user, "prism_manage")}
        homeHref="/prism"
      />
      <div className="flex-1">
        <FeatureGate hidden={hidden} isAdmin={user.role === "admin"}>
          {children}
        </FeatureGate>
      </div>
      {activityEnabled && canRecordActivity(user) && <ActivityTracker />}
    </div>
  );
}
