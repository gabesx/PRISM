"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { isPathHidden } from "@/lib/features";

/** A notice in the PRISM shell. It never links to a performance page: the person may not have access to one. */
export function PrismNotice({ title, body }: { title: string; body: string }) {
  return (
    <div className="max-w-xl mx-auto px-4 py-16 text-center">
      <div className="bg-white rounded-xl shadow-sm p-8">
        <h1 className="text-lg font-semibold text-slate-900">{title}</h1>
        <p className="text-sm text-slate-500 mt-2">{body}</p>
      </div>
    </div>
  );
}

/** The PRISM counterpart of FeatureGate: the same hidden-page and role-denied rules, with a way back that stays inside PRISM. */
export default function PrismFeatureGate({ hidden, denied = [], isAdmin, children }: { hidden: string[]; denied?: string[]; isAdmin: boolean; children: React.ReactNode }) {
  const pathname = usePathname();
  if (denied.length > 0 && isPathHidden(pathname, denied)) return <PrismNotice title="You don't have access to this page" body="Your role doesn't include this page. Ask an administrator if you need it." />;
  if (isAdmin || !isPathHidden(pathname, hidden)) return <>{children}</>;
  return (
    <div className="max-w-xl mx-auto px-4 py-16 text-center">
      <div className="bg-white rounded-xl shadow-sm p-8">
        <h1 className="text-lg font-semibold text-slate-900">This feature is turned off</h1>
        <p className="text-sm text-slate-500 mt-2">An administrator has hidden this page.</p>
        <Link href="/prism" className="mt-4 inline-block text-sm font-medium text-indigo-700 hover:underline">
          Back to PRISM
        </Link>
      </div>
    </div>
  );
}
