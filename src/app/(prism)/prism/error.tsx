"use client";

import PageError from "@/components/prism/PageError";

/** A page under /prism that failed. It covers every page without an error.tsx of its own, so it does not name what failed. */
export default function PrismError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return <PageError title="This page could not be loaded." retry={retry} />;
}
