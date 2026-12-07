import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { selfJiraUserIds } from "@/lib/performance/visibility";
import { canRecordActivity, isActivityLogEnabled } from "@/lib/activity/store";
import ActivityTracker from "@/components/ActivityTracker";
import AppHeader from "@/components/AppHeader";
import FeatureGate, { NoAccessNotice } from "@/components/FeatureGate";
import { isPathHidden } from "@/lib/features";
import { deniedPagesFor } from "@/lib/roles/access";
import { canSeePrism, hasCapability } from "@/lib/prism/access";
import { mayOpenAccountPageWithoutPerformance, mayOpenPrismSettingsWithoutPerformance, shouldLandInPrism } from "@/lib/prism/landing";
import { ACCOUNT_HREF, buildNav, buildPrismNav, firstNavHref } from "@/lib/nav";
import { getShellBranding } from "@/lib/branding/shell";
import { loadRoles } from "@/lib/roles/store";
import { roleKeyOf } from "@/lib/roles/session";
import { hiddenFeatureIds } from "@/lib/shellHidden";

/**
 * Shared authenticated application shell.
 * Owns AppHeader + page chrome. Nested routes must not render their own header.
 */
export default async function AuthenticatedLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getCurrentUser();
  // A valid-looking cookie with no matching active account lands here: say so, so the proxy lets the login page show
  // instead of redirecting back into the app (an endless redirect loop).
  if (!user) redirect("/login?session=expired");
  // The person's own role name for the profile menu. `user.role` is the BASE role (a custom role such as "Leads" is carried as "manager" so every check treats it alike).
  const roleLabel = (await loadRoles().catch(() => null))?.get(roleKeyOf(user))?.label ?? roleKeyOf(user);

  if (!hasPermission(user, "access_performance")) {
    // The one page such a person may open here is My account (forced password change, sign-in methods), in a minimal shell with no performance menu.
    if ((await headers()).get("x-pathname") === ACCOUNT_HREF && mayOpenAccountPageWithoutPerformance(user)) {
      const brand = await getShellBranding();
      return (
        <div className="min-h-screen bg-slate-100 flex flex-col">
          <AppHeader
            userName={user.name}
            role={user.role}
            roleLabel={roleLabel}
            canManageUsers={false}
            navGroups={user.mustChangePassword ? [] : buildPrismNav({ canOpenSettings: false })}
            homeHref={user.mustChangePassword ? ACCOUNT_HREF : "/prism"}
            brand={{ name: brand.name, logoUrl: brand.logoUrl }}
          />
          <div className="flex-1">{children}</div>
        </div>
      );
    }
    // PRISM Integration for a person who administers PRISM but cannot open the dashboard: that one Settings page, in the same minimal shell (the role's page
    // access still applies, so a role denied the page gets the no-access notice).
    if ((await headers()).get("x-pathname") === "/settings/prism" && mayOpenPrismSettingsWithoutPerformance(user)) {
      const [brand, deniedHere] = await Promise.all([getShellBranding(), deniedPagesFor(user)]);
      return (
        <div className="min-h-screen bg-slate-100 flex flex-col">
          <AppHeader
            userName={user.name}
            role={user.role}
            roleLabel={roleLabel}
            canManageUsers={false}
            navGroups={buildPrismNav({ canOpenSettings: true }).filter((g) => g.id === "settings" || hasCapability(user, "prism_access"))} /* a person who only administers PRISM has no PRISM views to open */
            homeHref="/prism"
            brand={{ name: brand.name, logoUrl: brand.logoUrl }}
          />
          <div className="flex-1">{isPathHidden("/settings/prism", deniedHere) ? <NoAccessNotice /> : children}</div>
        </div>
      );
    }
    // Sign-in and "/" go to /performance; someone who can use PRISM but not this dashboard lands in PRISM instead of on a 403.
    if (await shouldLandInPrism(user)) redirect("/prism");
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-100">
        <div className="bg-white rounded-xl shadow p-8 text-center">
          <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
          <p className="text-sm text-slate-500 mt-2">
            You don&apos;t have permission to access this area.
          </p>
        </div>
      </div>
    );
  }

  // The actor's own performance page (header name/badge links here). `hidden` = hidden by an administrator or still switched off (lib/shellHidden.ts).
  const [selfIds, activityEnabled, hidden, brand] = await Promise.all([
    selfJiraUserIds(user),
    isActivityLogEnabled(),
    hiddenFeatureIds(),
    getShellBranding(),
  ]);

  // Page access by role. Admin is never restricted. The pages the role may not open leave the menus; on a direct load or refresh the layout also refuses to
  // render the page itself (the proxy forwards the real path), and the client gate covers in-app navigation. This decides which PAGES open: what a person
  // may see or change is still decided by their capabilities and visibility scope on every page and API route.
  const denied = await deniedPagesFor(user);
  const requestedPath = (await headers()).get("x-pathname") ?? "";
  const blocked = denied.length > 0 && isPathHidden(requestedPath, denied);

  // Team Performance is the landing page. When this role has it closed, send them to the first page they can open instead of a "no access" notice (the menu
  // already leaves it out). The target is never a denied or hidden page, so this cannot loop; with nothing left to open, the notice below stays.
  if (blocked && denied.includes("team-performance") && requestedPath.split(/[?#]/)[0].replace(/\/+$/, "") === "/performance") {
    const menu = buildNav(user.role, hasPermission(user, "manage_users"), [...new Set([...hidden, ...denied])], {
      manageRoles: hasPermission(user, "manage_roles"),
      manageSettings: hasPermission(user, "manage_settings"),
      prismAccess: canSeePrism(user),
      prismManage: hasCapability(user, "prism_manage"),
    });
    const landing = firstNavHref(menu);
    if (landing && landing !== "/performance") redirect(landing);
  }

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col">
      <AppHeader
        userName={user.name}
        role={user.role}
        roleLabel={roleLabel}
        canManageUsers={hasPermission(user, "manage_users")}
        canManageRoles={hasPermission(user, "manage_roles")}
        canManageSettings={hasPermission(user, "manage_settings")}
        selfJiraUserId={selfIds[0] ?? null}
        hiddenFeatures={[...new Set([...hidden, ...denied])]}
        brand={{ name: brand.name, logoUrl: brand.logoUrl }}
        canAccessPrism={canSeePrism(user)}
        showNotifications={hasCapability(user, "prism_access")}
        canManagePrism={hasCapability(user, "prism_manage")}
      />
      <div className="flex-1">
        {blocked ? (
          <NoAccessNotice homeDenied={denied.includes("team-performance")} />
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
