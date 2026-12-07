import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canRecordActivity, isActivityLogEnabled } from "@/lib/activity/store";
import ActivityTracker from "@/components/ActivityTracker";
import AppHeader from "@/components/AppHeader";
import FeatureGate, { NoAccessNotice } from "@/components/FeatureGate";
import { isPathHidden } from "@/lib/features";
import { deniedPagesFor } from "@/lib/roles/access";
import { canSeePrism, hasCapability } from "@/lib/prism/access";
import { getShellBranding } from "@/lib/branding/shell";
import { loadRoles } from "@/lib/roles/store";
import { roleKeyOf } from "@/lib/roles/session";
import { hiddenFeatureIds } from "@/lib/shellHidden";

/** Shared authenticated shell for Settings and My account. Owns AppHeader + page chrome; nested routes must not render their own header. */
export default async function AuthenticatedLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  // A valid-looking cookie with no matching active account lands here: say so, so the proxy lets the login page show
  // instead of redirecting back into the app (an endless redirect loop).
  if (!user) redirect("/login?session=expired");
  // The person's own role name for the profile menu (`user.role` is the BASE role; a custom role is carried as "manager").
  const roleLabel = (await loadRoles().catch(() => null))?.get(roleKeyOf(user))?.label ?? roleKeyOf(user);

  const [activityEnabled, hidden, brand, denied] = await Promise.all([
    isActivityLogEnabled(),
    hiddenFeatureIds(),
    getShellBranding(),
    deniedPagesFor(user),
  ]);
  // Pages the role may not open: the menus drop them and a direct load shows the notice (the proxy forwards the real path).
  const requestedPath = (await headers()).get("x-pathname") ?? "";
  const blocked = denied.length > 0 && isPathHidden(requestedPath, denied);

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col">
      <AppHeader
        userName={user.name}
        role={user.role}
        roleLabel={roleLabel}
        canManageUsers={hasPermission(user, "manage_users")}
        canManageRoles={hasPermission(user, "manage_roles")}
        canManageSettings={hasPermission(user, "manage_settings")}
        hiddenFeatures={[...new Set([...hidden, ...denied])]}
        brand={{ name: brand.name, logoUrl: brand.logoUrl }}
        canAccessPrism={canSeePrism(user)}
        showNotifications={hasCapability(user, "prism_access")}
        canManagePrism={hasCapability(user, "prism_manage")}
        homeHref="/prism"
      />
      <div className="flex-1">
        {blocked ? (
          <NoAccessNotice />
        ) : (
          <FeatureGate hidden={hidden} denied={denied} isAdmin={user.role === "admin"}>
            {children}
          </FeatureGate>
        )}
      </div>
      {activityEnabled && canRecordActivity(user) && <ActivityTracker />}
    </div>
  );
}
