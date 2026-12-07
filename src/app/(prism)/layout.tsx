import { redirect } from "next/navigation";
import { headers } from "next/headers";
import ActivityTracker from "@/components/ActivityTracker";
import AppHeader from "@/components/AppHeader";
import PrismFeatureGate, { PrismNotice } from "@/components/prism/PrismFeatureGate";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canRecordActivity, isActivityLogEnabled } from "@/lib/activity/store";
import { getShellBranding } from "@/lib/branding/shell";
import { isPathHidden } from "@/lib/features";
import { buildPrismNav } from "@/lib/nav";
import { hasCapability } from "@/lib/prism/access";
import { prismEnabled } from "@/lib/prism/flags";
import { deniedPagesFor } from "@/lib/roles/access";
import { selfJiraUserIds } from "@/lib/performance/visibility";
import { hiddenFeatureIds } from "@/lib/shellHidden";

/**
 * The PRISM shell: the same header, branding and session as the dashboard, but its OWN authorization boundary. It asks for `prism_access` and
 * never for `access_performance`, so a person can hold one without the other. `prism_manage` does not open this layout (it is not a content
 * permission) and which repositories a person sees is decided per repository by their grants, in every page and route below.
 */
export default async function PrismLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login?session=expired");

  if (!hasCapability(user, "prism_access")) {
    return <PrismNotice title="403 — Forbidden" body="You don't have permission to open PRISM. Ask an administrator for access." />;
  }
  if (!(await prismEnabled())) {
    return <PrismNotice title="PRISM is switched off" body="An administrator has not turned the GitHub integration on yet." />;
  }

  const performanceAccess = hasPermission(user, "access_performance");
  const [activityEnabled, hidden, brand, denied, selfIds] = await Promise.all([
    isActivityLogEnabled(),
    hiddenFeatureIds(),
    getShellBranding(),
    deniedPagesFor(user),
    performanceAccess ? selfJiraUserIds(user) : Promise.resolve([] as number[]),
  ]);
  const requestedPath = (await headers()).get("x-pathname") ?? "";
  const blocked = denied.length > 0 && isPathHidden(requestedPath, denied);
  // A person who can ALSO open the dashboard gets the full menu here (Performance, Planning, Delivery, Quality, PRISM, Settings), so PRISM is one more
  // place in the same application, not a dead end. A PRISM-only person keeps the PRISM-only menu: they have nothing else to open.
  const prismOnlyNav = performanceAccess ? undefined : buildPrismNav({ canOpenSettings: hasCapability(user, "prism_manage"), hidden: [...hidden, ...denied] });

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col">
      <AppHeader
        userName={user.name}
        role={user.role}
        canManageUsers={hasPermission(user, "manage_users")}
        canManageRoles={hasPermission(user, "manage_roles")}
        canManageSettings={hasPermission(user, "manage_settings")}
        selfJiraUserId={selfIds[0] ?? null}
        hiddenFeatures={[...new Set([...hidden, ...denied])]}
        canAccessPrism
        showNotifications
        canManagePrism={hasCapability(user, "prism_manage")}
        navGroups={prismOnlyNav}
        homeHref={performanceAccess ? "/performance" : "/prism"}
        brand={{ name: brand.name, logoUrl: brand.logoUrl }}
      />
      <div className="flex-1">
        {blocked ? (
          <PrismNotice title="You don't have access to this page" body="Your role doesn't include this page. Ask an administrator if you need it." />
        ) : (
          <PrismFeatureGate hidden={hidden} denied={denied} isAdmin={user.role === "admin"}>
            {children}
          </PrismFeatureGate>
        )}
      </div>
      {activityEnabled && canRecordActivity(user) && <ActivityTracker />}
    </div>
  );
}
