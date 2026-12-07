import type { Metadata } from "next";
import { headers } from "next/headers";
import { getCurrentUser } from "@/lib/auth";
import GithubDocsSettingsForm from "@/components/prism/GithubDocsSettingsForm";
import GithubDocsStatus from "@/components/prism/docs/GithubDocsStatus";
import PrismSettings from "@/components/prism/PrismSettings";
import { requestOriginOf } from "@/lib/prism/docs/credentials";
import { docsSetupStatus } from "@/lib/prism/docs/status";
import { healthSnapshot } from "@/lib/prism/installations";
import { getAllSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Settings" };

/** The one settings page: the GitHub App and the PRISM integration (everyone the catalogue identifies may change it). Linking your own GitHub account lives in the sidebar profile menu. */
export default async function SettingsPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  const [settings, health, docsStatus] = await Promise.all([
    getAllSettings(),
    healthSnapshot(),
    docsSetupStatus(requestOriginOf(await headers())).catch(() => null),
  ]);
  return (
    <div className="space-y-6 pb-28">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">Settings</h1>
        <p className="text-sm text-slate-500 mt-1">
          You are <strong>{user.name}</strong> ({user.email}).
        </p>
      </div>
      <GithubDocsSettingsForm
        appId={String(settings["prism.github.app_id"] ?? "")}
        privateKeySaved={Boolean(settings["prism.github.private_key"])}
        webhookSecretSaved={Boolean(settings["prism.github.webhook_secret"])}
        clientId={String(settings["prism.docs.client_id"] ?? "")}
        userLinkEnabled={Boolean(settings["prism.docs.user_link_enabled"])}
        clientSecretSaved={Boolean(settings["prism.docs.client_secret"])}
        readOnly={false}
        status={docsStatus ? <GithubDocsStatus status={docsStatus} /> : null}
      />
      <PrismSettings initialHealth={health} />
    </div>
  );
}
