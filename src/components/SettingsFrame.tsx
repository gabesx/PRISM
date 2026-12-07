import type { ReactNode } from "react";
import { getCurrentUser } from "@/lib/auth";
import { getSettingsNavItems } from "@/lib/settingsNavItems";
import SettingsNav from "@/components/SettingsNav";

/** The Settings shell (sidebar + breadcrumb) for pages that sit outside /settings but are listed in it. */
export default async function SettingsFrame({ children }: { children: ReactNode }) {
  const items = await getSettingsNavItems(await getCurrentUser());
  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6 sm:py-8">
      <SettingsNav items={items}>{children}</SettingsNav>
    </div>
  );
}
