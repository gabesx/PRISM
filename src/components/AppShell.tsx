import { Suspense } from "react";
import PrismFrame from "@/components/prism/PrismFrame";
import PrismSidebar from "@/components/prism/PrismSidebar";
import { cleanHidden, DEFAULT_HIDDEN, SIDEBAR_HIDDEN_KEY } from "@/lib/prism/sidebar";
import { getSetting } from "@/lib/settings";

/** The page chrome of the whole application: the sidebar (PRISM views, Settings, notifications) and the page beside it. No top header: the catalogue provides it. */
export default async function AppShell({ userName, children }: { userName: string; children: React.ReactNode }) {
  const hidden = cleanHidden(await getSetting<unknown>(SIDEBAR_HIDDEN_KEY).catch(() => [...DEFAULT_HIDDEN]));
  return (
    <div className="app-bg min-h-screen">
      <PrismFrame
        sidebar={
          <Suspense fallback={null}>
            <PrismSidebar userName={userName} hidden={hidden} />
          </Suspense>
        }
      >
        {children}
      </PrismFrame>
    </div>
  );
}
