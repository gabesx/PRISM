import { getPublicLoginConfig } from "@/lib/config/authConfig";
import { DEFAULT_LOGIN_CONFIG } from "@/lib/branding/loginDefaults";
import LoginForm from "@/components/login/LoginForm";

// Branding is read on each request (settings and asset hashes are cached for a few seconds), not at build time.
export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; status?: string }>;
}) {
  const { error, status } = await searchParams;
  // A branding read that fails must never lock anyone out of signing in: fall back to the built-in page.
  const config = await getPublicLoginConfig().catch(() => DEFAULT_LOGIN_CONFIG);
  return <LoginForm config={config} ssoFailed={error === "sso"} registration={status === "pending" || status === "rejected" ? status : undefined} />;
}
