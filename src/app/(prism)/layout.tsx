import AppShell from "@/components/AppShell";
import { PrismNotice } from "@/components/prism/PrismNotice";
import { getCurrentUser } from "@/lib/auth";
import { prismEnabled } from "@/lib/prism/flags";

/**
 * The PRISM shell. Everyone the catalogue lets through may open PRISM and every onboarded repository; who they are comes from the catalogue's
 * identity header (lib/auth.ts).
 */
export default async function PrismLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) return <PrismNotice title="Open PRISM from the catalogue" body="PRISM could not tell who you are. Open it through the catalogue." />;
  if (!(await prismEnabled())) {
    return <PrismNotice title="PRISM is switched off" body="The GitHub integration has not been turned on yet. Switch it on in Settings > PRISM Integration (/settings/prism)." />;
  }
  return (
    <AppShell userName={user.name}>{children}</AppShell>
  );
}
