import AppShell from "@/components/AppShell";
import { PrismNotice } from "@/components/prism/PrismNotice";
import { getCurrentUser } from "@/lib/auth";

/** Shared shell for the settings pages: the same sidebar as PRISM, with no PRISM-on check (this is where PRISM is switched on). */
export default async function AuthenticatedLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) return <PrismNotice title="Open PRISM from the catalogue" body="PRISM could not tell who you are. Open it through the catalogue." />;
  return (
    <AppShell user={{ id: user.id, name: user.name }}>{children}</AppShell>
  );
}
