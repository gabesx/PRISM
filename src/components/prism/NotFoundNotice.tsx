import Link from "next/link";
import { EmptyState } from "./EmptyState";

/** What a not-found.tsx shows. It does not say which reason applies: that a repository exists is itself something a person may not be allowed to know. */
export default function NotFoundNotice() {
  return (
    <EmptyState title="Page not found" heading="h1">
      <p>The address may be wrong, or the page may have been removed or belong to a repository PRISM no longer shows.</p>
      <p><Link href="/prism" className="font-medium text-indigo-700 underline focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">Go to the Pull Request List</Link></p>
    </EmptyState>
  );
}
