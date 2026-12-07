"use client";

import { FormEvent, KeyboardEvent, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { safeRedirectPath } from "@/lib/safeRedirect";
import type { PublicLoginConfig } from "@/lib/config/authConfig";
import LoginView from "@/components/login/LoginView";
import { safeContactHref } from "@/lib/branding/contacts";

const input =
  "w-full rounded-lg border border-[var(--lv-border)] bg-[var(--lv-input)] px-3 py-2 text-sm text-[var(--lv-text)] focus:outline-none focus:ring-2 focus:ring-[color:var(--lv-focus)] focus:border-[color:var(--lv-focus)]";

/**
 * The sign-in form inside the branded frame. With `preview` it renders the same markup, read-only and out of the tab order, for the
 * branding page; it never submits and never touches the router.
 */
export default function LoginForm({
  config,
  preview = false,
  compact = false,
  ssoFailed = false,
  registration,
}: {
  config: PublicLoginConfig;
  preview?: boolean;
  compact?: boolean;
  /** A Google round trip failed (/login?error=sso): one message for every cause, so it says nothing about who has an account. */
  ssoFailed?: boolean;
  /** Google verified the person but an administrator has not let them in (/login?status=pending|rejected). No session exists either way. */
  registration?: "pending" | "rejected";
}) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const { password: passwordOn, google: googleOn } = config.methods;
  const c = config.content;
  // With both methods on they sit behind two tabs; with one, that method is shown directly.
  const tabbed = googleOn && passwordOn;
  const [method, setMethod] = useState<"sso" | "password">("sso");
  const showSso = googleOn && (!tabbed || method === "sso");
  const showPassword = passwordOn && (!tabbed || method === "password");
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const next = e.key === "ArrowLeft" || e.key === "Home" ? "sso" : "password";
    setMethod(next);
    document.getElementById(`${preview ? "preview-" : ""}login-tab-${next}`)?.focus();
  };

  async function handleGoogle() {
    if (preview) return;
    setError(null);
    setGoogleLoading(true);
    try {
      const res = await fetch("/api/auth/google/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          intent: "login",
          next: new URLSearchParams(window.location.search).get("next"),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success || typeof data.url !== "string") {
        setError(data.message ?? "Google sign-in is not available right now.");
        return;
      }
      window.location.assign(data.url);
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setGoogleLoading(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (preview) return;
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.message ?? "Login failed. Please try again.");
        return;
      }
      router.push(
        safeRedirectPath(
          new URLSearchParams(window.location.search).get("next"),
          window.location.origin,
        ),
      );
      router.refresh();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  const id = (name: string) => (preview ? `preview-${name}` : name);
  // The preview sits inside the branding page's own <form>, and forms cannot nest: there it is a plain container. It is not
  // disabled (that would dim it and misrepresent the page); the wrapper around it is inert, so nothing in it can be used.
  const Frame = (preview ? "div" : "form") as "form";

  return (
    <LoginView config={config} compact={compact} preview={preview} hero>
      <h2 className="text-3xl font-bold tracking-tight text-[var(--lv-text)]">{c.heading}</h2>
      {(tabbed ? c.intro : c.introSingle) && (
        <p className="mt-2 text-base text-[var(--lv-muted)]">{tabbed ? c.intro : c.introSingle}</p>
      )}
      {tabbed && (
        <div role="tablist" aria-label="Sign-in method" className="mt-6 grid grid-cols-2 gap-1 rounded-2xl bg-[color-mix(in_srgb,var(--lv-border)_35%,transparent)] p-1.5">
          {(["sso", "password"] as const).map((m) => (
            <button
              key={m}
              id={`${preview ? "preview-" : ""}login-tab-${m}`}
              type="button"
              role="tab"
              aria-selected={method === m}
              aria-controls={`${preview ? "preview-" : ""}login-panel`}
              tabIndex={preview ? -1 : method === m ? 0 : -1}
              onClick={() => setMethod(m)}
              onKeyDown={onTabKey}
              className={`rounded-xl border-2 px-3 py-2.5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--lv-focus)] ${
                method === m ? "border-[var(--lv-brand)] bg-[var(--lv-card)] text-[var(--lv-text)] shadow-sm" : "border-transparent text-[var(--lv-muted)] hover:text-[var(--lv-text)]"
              }`}
            >
              {m === "sso" ? c.tabSso : c.tabPassword}
            </button>
          ))}
        </div>
      )}
      <div id={`${preview ? "preview-" : ""}login-panel`} role={tabbed ? "tabpanel" : undefined} aria-labelledby={tabbed ? `${preview ? "preview-" : ""}login-tab-${method}` : undefined} className="mt-6">
      {registration === "pending" && (
        <div role="status" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          <p className="font-medium">Your access request is awaiting approval.</p>
          <p className="mt-0.5">An administrator will review it. You can sign in with Google again once it has been approved.</p>
        </div>
      )}
      {registration === "rejected" && (
        <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          Your access request was not approved. Please contact an administrator if you think this is a mistake.
        </div>
      )}
      {ssoFailed && (
        <div
          role="alert"
          className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
        >
          We could not sign you in with Google. If you already have an account,
          sign in with your email and password, or ask an administrator for
          help.
        </div>
      )}
      {showSso && (
        <button
          type="button"
          tabIndex={preview ? -1 : undefined}
          disabled={googleLoading}
          onClick={() => void handleGoogle()}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-[var(--lv-border)] bg-[var(--lv-input)] px-4 py-2.5 text-sm font-semibold text-[var(--lv-text)] transition-[background-color,transform] duration-[160ms] ease-[var(--ease-out)] hover:opacity-90 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-60"
        >
          <svg aria-hidden="true" viewBox="0 0 18 18" className="h-4 w-4">
            <path
              fill="#4285F4"
              d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z"
            />
            <path
              fill="#34A853"
              d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z"
            />
            <path
              fill="#FBBC05"
              d="M3.97 10.72A5.4 5.4 0 0 1 3.68 9c0-.6.1-1.18.29-1.72V4.95H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.05l3.01-2.33Z"
            />
            <path
              fill="#EA4335"
              d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z"
            />
          </svg>
          {googleLoading ? "Redirecting…" : "Continue with Google"}
        </button>
      )}
      {showSso && c.notice && (
        <p className="mt-4 flex items-start gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <svg aria-hidden="true" viewBox="0 0 24 24" className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 11v5M12 8h.01" />
          </svg>
          {c.notice}
        </p>
      )}
      {error && !passwordOn && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
        >
          {error}
        </div>
      )}
      {showPassword && (
        <Frame onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor={id("email")}
              className="block text-sm font-medium text-[var(--lv-label)] mb-1"
            >
              Email
            </label>
            <input
              id={id("email")}
              type="email"
              required
              readOnly={preview}
              tabIndex={preview ? -1 : undefined}
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={input}
              placeholder="admin@example.id"
            />
          </div>

          <div>
            <label
              htmlFor={id("password")}
              className="block text-sm font-medium text-[var(--lv-label)] mb-1"
            >
              Password
            </label>
            <input
              id={id("password")}
              type="password"
              required
              readOnly={preview}
              tabIndex={preview ? -1 : undefined}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={input}
              placeholder="••••••••"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 opacity-100 scale-100 transition-[opacity,transform] duration-200 ease-[var(--ease-out)] starting:scale-[0.97] starting:opacity-0"
            >
              {error}
            </div>
          )}

          <button
            type={preview ? "button" : "submit"}
            tabIndex={preview ? -1 : undefined}
            disabled={loading}
            className="w-full rounded-lg bg-[var(--lv-brand)] px-4 py-2.5 text-sm font-semibold text-[color:var(--lv-on-brand)] hover:text-[color:var(--lv-on-brand-hover)] transition-[background-color,transform] duration-[160ms] ease-[var(--ease-out)] hover:bg-[var(--lv-brand-hover)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-60 disabled:active:scale-100"
          >
            {loading ? "Signing in…" : "Sign in"}
          </button>
        </Frame>
      )}
      {!passwordOn && !googleOn && (
        <p
          role="alert"
          className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          Sign-in is not available right now. Please contact an administrator.
        </p>
      )}
      </div>
      <div className="mt-6 border-t border-[var(--lv-border)] pt-5 text-center">
      <p className="text-xs text-[var(--lv-muted)]">
        By signing in you agree to the{" "}
        <Link
          href="/terms"
          className="font-medium text-[var(--lv-link)] hover:underline"
        >
          Terms &amp; Conditions
        </Link>
        , including how your activity is recorded.
      </p>
      {c.supportContacts.length > 0 && (
        <p className="mt-4 inline-flex max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-full bg-[color-mix(in_srgb,var(--lv-border)_35%,transparent)] px-4 py-2 text-sm text-[var(--lv-muted)]">
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 14v-2a9 9 0 0 1 18 0v2M3 14h3a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2v-3ZM21 14h-3a1 1 0 0 0-1 1v3a1 1 0 0 0 1 1h1a2 2 0 0 0 2-2v-3Z" />
          </svg>
          <span>Support:</span>
          {c.supportContacts.map((contact, i) => {
            const href = safeContactHref(contact.url);
            const web = href !== null && /^https?:/i.test(href);
            return (
              <span key={`${contact.name}-${i}`} className="inline-flex items-center gap-2">
                {i > 0 && <span aria-hidden="true">/</span>}
                {href ? (
                  <a
                    href={preview ? undefined : href}
                    tabIndex={preview ? -1 : undefined}
                    {...(web ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                    className="font-semibold text-[var(--lv-text)] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--lv-focus)]"
                  >
                    {contact.name}
                  </a>
                ) : (
                  <strong className="font-semibold text-[var(--lv-text)]">{contact.name}</strong>
                )}
              </span>
            );
          })}
        </p>
      )}
      </div>
    </LoginView>
  );
}
