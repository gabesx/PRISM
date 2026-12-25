import type { Metadata } from "next";
import NotFoundNotice from "@/components/prism/NotFoundNotice";

export const metadata: Metadata = { title: "Page not found" };

/** Any address that matches no page. There is no signed-in person here, so no sidebar. */
export default function NotFound() {
  return (
    <div className="app-bg min-h-screen">
      <main className="mx-auto max-w-3xl px-4 py-16"><NotFoundNotice /></main>
    </div>
  );
}
