import type { OnDemandFailure } from "@/lib/prism/github/onDemand";
import { failureText } from "@/lib/prism/pulls/failures";

export default function FailureNotice({ reason, what }: { reason: OnDemandFailure; what: string }) {
  return <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{failureText(reason, what)}</p>;
}
