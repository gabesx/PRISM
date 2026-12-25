import { Suspense } from "react";
import PrismFrame from "@/components/prism/PrismFrame";
import PrismSidebar from "@/components/prism/PrismSidebar";
import { pinnedSavedViews } from "@/lib/prism/pulls/savedViews";
import { cleanHidden, DEFAULT_HIDDEN, SIDEBAR_HIDDEN_KEY } from "@/lib/prism/sidebar";
import { getSetting } from "@/lib/settings";

/** The page chrome of the whole application: the sidebar (PRISM views, Settings, notifications) and the page beside it. No top header: the catalogue provides it. */
export default async function AppShell({ user, children }: { user: { id: number; name: string }; children: React.ReactNode }) {
  // The sidebar must survive a failure of either: without it there is no way to another page.
  const [hidden, pinned] = await Promise.all([getSetting<unknown>(SIDEBAR_HIDDEN_KEY).catch(() => [...DEFAULT_HIDDEN]).then(cleanHidden), pinnedSavedViews(user.id).catch(() => [])]);
  return (
    <div className="app-bg min-h-screen">
      <PrismFrame
        sidebar={
          <Suspense fallback={null}>
            <PrismSidebar userName={user.name} hidden={hidden} pinned={pinned} />
          </Suspense>
        }
      >
        {children}
      </PrismFrame>
    </div>
  );
}
