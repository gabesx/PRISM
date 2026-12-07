import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getPublicLoginConfig } from "@/lib/config/authConfig";
import { DEFAULT_LOGIN_CONFIG } from "@/lib/branding/loginDefaults";
import { LINK_CHALLENGE_COOKIE, peekLinkChallenge } from "@/lib/linkChallenges";
import LinkAccountForm from "@/components/login/LinkAccountForm";

export const dynamic = "force-dynamic";

/** The second step of a first-time Google sign-in: prove the account's password. Without a live challenge there is nothing to do here. */
export default async function LinkAccountPage() {
  const token = (await cookies()).get(LINK_CHALLENGE_COOKIE)?.value ?? "";
  const challenge = await peekLinkChallenge(token).catch(() => null);
  if (!challenge) redirect("/login?error=sso");
  const config = await getPublicLoginConfig().catch(() => DEFAULT_LOGIN_CONFIG);
  return <LinkAccountForm config={config} googleEmail={challenge.email} />;
}
