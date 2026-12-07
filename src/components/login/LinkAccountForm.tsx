"use client";

import { FormEvent, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { PublicLoginConfig } from "@/lib/config/authConfig";
import LoginView from "@/components/login/LoginView";

const input =
  "w-full rounded-lg border border-[var(--lv-border)] bg-[var(--lv-input)] px-3 py-2 text-sm text-[var(--lv-text)] focus:outline-none focus:ring-2 focus:ring-[color:var(--lv-focus)] focus:border-[color:var(--lv-focus)]";

/**
 * First time signing in with Google to an account that has a password: Google has said who you are, and the account's password
 * confirms the account is yours. Only then are the two connected.
 */
export default function LinkAccountForm({ config, googleEmail }: { config: PublicLoginConfig; googleEmail: string }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/google/link-confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        setError(data.message ?? "That did not work. Please try again.");
        return;
      }
      router.push(data.must_change_password ? "/settings/account" : "/performance");
      router.refresh();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <LoginView config={config}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <p className="text-sm text-[var(--lv-text)]">
          You signed in to Google as <strong>{googleEmail}</strong>. Enter the password of your existing account to connect the two. You only do this once.
        </p>
        <div>
          <label htmlFor="link-password" className="block text-sm font-medium text-[var(--lv-label)] mb-1">
            Account password
          </label>
          <input id="link-password" type="password" required autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} className={input} />
        </div>
        {error && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </div>
        )}
        <button
          type="submit"
          disabled={loading}
          className="w-full rounded-lg bg-[var(--lv-brand)] px-4 py-2.5 text-sm font-semibold text-[color:var(--lv-on-brand)] hover:text-[color:var(--lv-on-brand-hover)] transition-[background-color,transform] duration-[160ms] ease-[var(--ease-out)] hover:bg-[var(--lv-brand-hover)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-60 disabled:active:scale-100"
        >
          {loading ? "Connecting…" : "Connect and sign in"}
        </button>
        <p className="text-xs text-[var(--lv-muted)]">
          <Link href="/login" className="font-medium text-[var(--lv-link)] hover:underline">
            Back to sign in
          </Link>
        </p>
      </form>
    </LoginView>
  );
}
