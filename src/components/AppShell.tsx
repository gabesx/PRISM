import { Suspense } from "react";
import PrismFrame from "@/components/prism/PrismFrame";
import PrismSidebar from "@/components/prism/PrismSidebar";

/** The page chrome of the whole application: the sidebar (PRISM views, Settings, notifications) and the page beside it. No top header: the catalogue provides it. */
export default function AppShell({ userName, children }: { userName: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-slate-100">
      <PrismFrame
        sidebar={
          <Suspense fallback={null}>
            <PrismSidebar userName={userName} />
          </Suspense>
        }
      >
        {children}
      </PrismFrame>
    </div>
  );
}
