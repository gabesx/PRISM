"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export default function DisconnectButton({ redirectTo = "/settings/account?tab=integrations" }: { redirectTo?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await fetch("/api/prism/docs/connection", { method: "DELETE" });
        } finally {
          router.push(redirectTo);
          router.refresh();
          setBusy(false);
        }
      }}
      className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
    >
      Disconnect GitHub
    </button>
  );
}
