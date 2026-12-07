import { getCurrentUser } from "@/lib/auth";
import { getSettingsNavItems } from "@/lib/settingsNavItems";
import SettingsNav from "@/components/SettingsNav";

/**
 * Settings section layout — breadcrumb and grouped navigation over the page content.
 * The header's Settings entry links in; the navigation switches between Settings pages.
 */
export default async function SettingsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const items = await getSettingsNavItems(await getCurrentUser());
  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6 sm:py-8">
      <SettingsNav items={items}>{children}</SettingsNav>
    </div>
  );
}
