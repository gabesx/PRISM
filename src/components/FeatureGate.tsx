"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { isPathHidden } from "@/lib/features";

/** The notice shown in place of a page the person's role may not open. Server and client both render it. */
export function NoAccessNotice({ homeDenied = false }: { homeDenied?: boolean }) {
  return (
    <div className="max-w-xl mx-auto px-4 py-16 text-center">
      <div className="bg-white rounded-xl shadow-sm p-8">
        <h1 className="text-lg font-semibold text-slate-900">You don&apos;t have access to this page</h1>
        <p className="text-sm text-slate-500 mt-2">Your role doesn&apos;t include this page. Ask an administrator if you need it.</p>
        {/* Team Performance itself may be closed for this role: do not send them back to the page that just refused them. */}
        <Link href={homeDenied ? "/settings/account" : "/performance"} className="mt-4 inline-block text-sm font-medium text-indigo-700 hover:underline">
          {homeDenied ? "Go to My account" : "Back to Team Performance"}
        </Link>
      </div>
    </div>
  );
}

/**
 * Shows a "turned off" notice in place of a page an admin has hidden (admins still reach it, to turn it back on), and a "no access" notice in place of a
 * page the person's role may not open (page access is never overridden for them). `denied` is empty for admins.
 */
export default function FeatureGate({
  hidden,
  denied = [],
  isAdmin,
  children,
}: {
  hidden: string[];
  denied?: string[];
  isAdmin: boolean;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  if (denied.length > 0 && isPathHidden(pathname, denied)) return <NoAccessNotice homeDenied={denied.includes("team-performance")} />;
  if (isAdmin || !isPathHidden(pathname, hidden)) return <>{children}</>;
  return (
    <div className="max-w-xl mx-auto px-4 py-16 text-center">
      <div className="bg-white rounded-xl shadow-sm p-8">
        <h1 className="text-lg font-semibold text-slate-900">This feature is turned off</h1>
        <p className="text-sm text-slate-500 mt-2">An administrator has hidden this page. Ask an admin if you still need it.</p>
        <Link href="/performance" className="mt-4 inline-block text-sm font-medium text-indigo-700 hover:underline">
          Back to Team Performance
        </Link>
      </div>
    </div>
  );
}
