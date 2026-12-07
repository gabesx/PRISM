"use client";

import NotificationBell from "@/components/prism/NotificationBell";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import LogoutButton from "@/components/LogoutButton";
import { ACCOUNT_HREF, buildNav, resolveActiveGroup, type NavGroup } from "@/lib/nav";

const BarChartIcon = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <line x1="6" y1="20" x2="6" y2="13" />
    <line x1="12" y1="20" x2="12" y2="7" />
    <line x1="18" y1="20" x2="18" y2="11" />
  </svg>
);
const DeliveryIcon = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="3 17 9 11 13 15 21 7" />
    <polyline points="15 7 21 7 21 13" />
  </svg>
);
const PlanningIcon = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="4" width="18" height="17" rx="2" />
    <line x1="3" y1="10" x2="21" y2="10" />
    <line x1="8" y1="2" x2="8" y2="6" />
    <line x1="16" y1="2" x2="16" y2="6" />
  </svg>
);
const GridIcon = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="3" width="7" height="7" rx="1" />
    <rect x="14" y="3" width="7" height="7" rx="1" />
    <rect x="3" y="14" width="7" height="7" rx="1" />
    <rect x="14" y="14" width="7" height="7" rx="1" />
  </svg>
);
const ClipboardIcon = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="8" y="2" width="8" height="4" rx="1" />
    <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
  </svg>
);

const PrismIcon = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="6" cy="6" r="2.5" />
    <circle cx="6" cy="18" r="2.5" />
    <circle cx="18" cy="12" r="2.5" />
    <path d="M6 8.5v7M8.5 6H12a3 3 0 0 1 3 3v.5" />
  </svg>
);

const GROUP_ICONS: Record<string, React.ReactNode> = {
  prism: PrismIcon,
  performance: BarChartIcon,
  planning: PlanningIcon,
  delivery: DeliveryIcon,
  quality: ClipboardIcon,
  settings: GridIcon,
};

function NavMenus({
  groups,
  active,
}: {
  groups: NavGroup[];
  active: string | undefined;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const navRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (navRef.current && !navRef.current.contains(e.target as Node)) setOpen(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <nav ref={navRef} aria-label="Main" className="hidden lg:flex items-center gap-1">
      {groups.map((g) => {
        const isActive = active === g.id;
        const isOpen = open === g.id;
        if (g.id === "settings") {
          // Settings pages are tabs inside the section, so the header just links in.
          return (
            <Link
              key={g.id}
              href={g.items[0]?.href ?? "/settings/account"}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 sm:px-3 py-1.5 text-sm font-medium transition-colors ${
                isActive ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              {GROUP_ICONS[g.id]}
              <span>{g.label}</span>
            </Link>
          );
        }
        return (
          <div key={g.id} className="relative">
            <button
              type="button"
              onClick={() => setOpen(isOpen ? null : g.id)}
              aria-expanded={isOpen}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 sm:px-3 py-1.5 text-sm font-medium transition-colors ${
                isActive || isOpen
                  ? "bg-slate-900 text-white"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              {GROUP_ICONS[g.id]}
              <span>{g.label}</span>
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                className={isOpen ? "rotate-180 transition-transform" : "transition-transform"}
              >
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>
            {isOpen && (
              <div className="absolute left-0 top-full mt-1 w-56 rounded-xl border border-slate-200 bg-white shadow-lg py-1 z-50">
                {g.items.map((it) => (
                  <Link
                    key={it.href}
                    href={it.href}
                    onClick={() => setOpen(null)}
                    className="block px-3 py-2 hover:bg-slate-50"
                  >
                    <div className="text-sm text-slate-800">{it.label}</div>
                    {it.hint && <div className="text-xs text-slate-400">{it.hint}</div>}
                  </Link>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );
}

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600";

/**
 * A button that shows a panel: Escape closes it and puts focus back on the button, a click outside or tabbing out of
 * the container closes it. The panel follows the button in the DOM, so Tab walks into it naturally.
 */
function useDisclosure() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const onBlur = (e: React.FocusEvent) => {
    if (open && !ref.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
  };
  return { open, setOpen, ref, buttonRef, onBlur };
}

/** Below lg the section menus collapse into one button; every destination stays one tap away. */
function MobileNav({ groups, active }: { groups: NavGroup[]; active: string | undefined }) {
  const { open, setOpen, ref, buttonRef, onBlur } = useDisclosure();
  return (
    <div ref={ref} onBlur={onBlur} className="lg:hidden">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls="mobile-nav"
        aria-label="Menu"
        className={`inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 ${open ? "bg-slate-100" : ""} ${focusRing}`}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          {open ? (
            <>
              <line x1="6" y1="6" x2="18" y2="18" />
              <line x1="18" y1="6" x2="6" y2="18" />
            </>
          ) : (
            <>
              <line x1="4" y1="7" x2="20" y2="7" />
              <line x1="4" y1="12" x2="20" y2="12" />
              <line x1="4" y1="17" x2="20" y2="17" />
            </>
          )}
        </svg>
      </button>
      {open && (
        <nav id="mobile-nav" aria-label="Main" className="absolute inset-x-0 top-full z-50 max-h-[calc(100vh-3.5rem)] overflow-y-auto border-b border-slate-200 bg-white px-4 py-3 shadow-lg">
          {groups.map((g) => (
            <div key={g.id} className="py-2">
              <p className={`flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide ${active === g.id ? "text-slate-900" : "text-slate-400"}`}>
                {GROUP_ICONS[g.id]}
                {g.label}
              </p>
              <ul className="mt-1">
                {g.items.map((it) => (
                  <li key={it.href}>
                    <Link href={it.href} className={`block rounded-lg px-3 py-2.5 hover:bg-slate-50 ${focusRing}`}>
                      <span className="text-sm text-slate-800">{it.label}</span>
                      {it.hint && <span className="block text-xs text-slate-400">{it.hint}</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      )}
    </div>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

/** Who is signed in: their page, My account and Sign out. */
function ProfileMenu({ userName, role, selfJiraUserId }: { userName: string; role: string; selfJiraUserId?: number | null }) {
  // `role` is the label to show (the person's own role, e.g. "Leads"), not the base role the menus are built from.
  const { open, setOpen, ref, buttonRef, onBlur } = useDisclosure();
  const item = `block w-full rounded-lg px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50 ${focusRing}`;
  return (
    <div ref={ref} onBlur={onBlur} className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls="profile-menu"
        aria-label={`Account menu for ${userName}`}
        className={`inline-flex items-center gap-2 rounded-lg p-1 sm:pr-2 hover:bg-slate-100 ${open ? "bg-slate-100" : ""} ${focusRing}`}
      >
        <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-slate-200 text-xs font-semibold text-slate-700" aria-hidden="true">
          {initials(userName)}
        </span>
        <span className="hidden max-w-[10rem] truncate text-sm text-slate-600 sm:inline">{userName}</span>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className={`hidden sm:block transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>
      {open && (
        <div id="profile-menu" className="absolute right-0 top-full z-50 mt-1 w-60 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
          <div className="px-3 py-2">
            <p className="truncate text-sm font-medium text-slate-900">{userName}</p>
            <span className="mt-0.5 inline-block rounded-full bg-slate-100 px-2 py-0.5 text-xs uppercase tracking-wide text-slate-500">{role}</span>
          </div>
          <ul className="border-t border-slate-100 pt-1">
            {selfJiraUserId != null && (
              <li>
                <Link href={`/performance/people/${selfJiraUserId}`} onClick={() => setOpen(false)} className={item}>
                  My performance
                </Link>
              </li>
            )}
            <li>
              <Link href={ACCOUNT_HREF} onClick={() => setOpen(false)} className={item}>
                My account
              </Link>
            </li>
            <li>
              <LogoutButton className={item} />
            </li>
          </ul>
        </div>
      )}
    </div>
  );
}

export default function AppHeader({
  userName,
  role,
  roleLabel,
  canManageUsers,
  canManageRoles,
  canManageSettings,
  selfJiraUserId,
  hiddenFeatures = [],
  brand,
  canAccessPrism,
  canManagePrism,
  showNotifications,
  navGroups,
  homeHref = "/performance",
}: {
  userName: string;
  role: string;
  /** What to show in the profile menu: the role's own name. The menus are still built from `role` (the base role). */
  roleLabel?: string;
  canManageUsers: boolean;
  canManageRoles?: boolean;
  canManageSettings?: boolean;
  selfJiraUserId?: number | null;
  hiddenFeatures?: string[];
  /** Saved branding, when there is any: the application name and light logo. Absent = the built-in header. */
  brand?: { name: string | null; logoUrl: string | null };
  /** Show the PRISM menu / the PRISM Integration settings entry (capability checks done by the caller). */
  canAccessPrism?: boolean;
  canManagePrism?: boolean;
  /** Show the notification bell (people with PRISM access: mentions and replies on dashboard comments). */
  showNotifications?: boolean;
  /** The PRISM layout supplies its own menus (it does not need performance access); everyone else builds them from the role. */
  navGroups?: NavGroup[];
  homeHref?: string;
}) {
  const pathname = usePathname();
  const active = resolveActiveGroup(pathname);
  const groups = navGroups ?? buildNav(role, canManageUsers, hiddenFeatures, { manageRoles: canManageRoles, manageSettings: canManageSettings, prismAccess: canAccessPrism, prismManage: canManagePrism });

  return (
    <header className="sticky top-0 z-30 bg-white border-b border-slate-200">
      <div className="relative max-w-[1280px] mx-auto px-4 h-14 flex items-center gap-2 sm:gap-6">
        <Link href={homeHref} className={`flex items-center gap-2 shrink min-w-0 rounded-lg ${focusRing}`}>
          {brand?.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- our own bounded asset route; no image optimizer needed
            <img src={brand.logoUrl} alt="" className="h-7 w-auto max-w-[8rem] shrink-0 object-contain" />
          ) : (
            <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-emerald-600 text-white text-sm font-bold shrink-0">
              {brand?.name ? brand.name.trim().charAt(0).toUpperCase() || "P" : "P"}
            </span>
          )}
          {brand?.name ? (
            <span className="font-semibold text-slate-900 truncate">{brand.name}</span>
          ) : (
            <>
              <span className="font-semibold text-slate-900 truncate">Performance</span>
              <span className="text-slate-400 text-sm hidden sm:inline shrink-0">Dashboard</span>
            </>
          )}
        </Link>

        {/* key remounts menus on route change so open dropdowns never survive navigation */}
        <NavMenus key={pathname} groups={groups} active={active} />

        <div className="ml-auto flex items-center gap-1 sm:gap-2 shrink-0">
          {showNotifications && <NotificationBell />}
          <MobileNav key={`m-${pathname}`} groups={groups} active={active} />
          <ProfileMenu key={`p-${pathname}`} userName={userName} role={roleLabel ?? role} selfJiraUserId={selfJiraUserId} />
        </div>
      </div>
    </header>
  );
}
