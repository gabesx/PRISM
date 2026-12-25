"use client";

import PageError from "@/components/prism/PageError";

/** Settings that failed to load. */
export default function SettingsError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return <PageError title="Settings could not be loaded." retry={retry} />;
}
