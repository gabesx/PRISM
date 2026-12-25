"use client";

import PageError from "@/components/prism/PageError";

/** A failure in a layout, so there is no sidebar to show it beside. */
export default function AppError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return <main className="mx-auto max-w-xl px-4 py-16"><PageError title="PRISM could not be loaded." retry={retry} /></main>;
}
