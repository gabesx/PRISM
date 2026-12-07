import AppHeader from "@/components/AppHeader";
import { PrismNotice } from "@/components/prism/PrismNotice";
import { getCurrentUser } from "@/lib/auth";

/** Shared shell for the settings pages: the same header as PRISM, with no PRISM-on check (this is where PRISM is switched on). */
export default async function AuthenticatedLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) return <PrismNotice title="Open PRISM from the catalogue" body="PRISM could not tell who you are. Open it through the catalogue." />;
  return (
    <div className="min-h-screen bg-slate-100 flex flex-col">
      <AppHeader userName={user.name} showNotifications homeHref="/prism" />
      <div className="flex-1">{children}</div>
    </div>
  );
}
