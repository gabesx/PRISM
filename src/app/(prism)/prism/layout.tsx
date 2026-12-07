import { Suspense } from "react";
import PrismFrame from "@/components/prism/PrismFrame";
import PrismSidebar from "@/components/prism/PrismSidebar";

/** Everything under /prism: the sidebar with the four views and the content beside it, except GitHub Docs, which takes the full width (see PrismFrame). The global header comes from the PRISM shell above. */
export default function PrismSectionLayout({ children }: { children: React.ReactNode }) {
  return (
    <PrismFrame
      sidebar={
        <Suspense fallback={null}>
          <PrismSidebar />
        </Suspense>
      }
    >
      {children}
    </PrismFrame>
  );
}
