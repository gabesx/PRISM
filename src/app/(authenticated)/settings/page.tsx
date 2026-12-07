import { headers } from "next/headers";
import { getCurrentUser } from "@/lib/auth";
import GithubIntegration from "@/components/prism/GithubIntegration";
import GithubDocsSettingsForm from "@/components/prism/GithubDocsSettingsForm";
import GithubDocsStatus from "@/components/prism/docs/GithubDocsStatus";
import PrismSettings from "@/components/prism/PrismSettings";
import { connectionState } from "@/lib/prism/docs/connection";
import { requestOriginOf } from "@/lib/prism/docs/credentials";
import { docsSetupStatus } from "@/lib/prism/docs/status";
import { docsScope } from "@/lib/prism/docs/service";
import { healthSnapshot } from "@/lib/prism/installations";
import { getAllSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

type Search = { connected?: string; connect_error?: string };

/** The one settings page: your own GitHub link, then the PRISM integration (everyone the catalogue identifies may change it). */
export default async function SettingsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await getCurrentUser();
  if (!user) return null;
  const params = await searchParams;
  const [settings, health, configured, connection, docsStatus] = await Promise.all([
    getAllSettings(),
    healthSnapshot(),
    docsScope().then((s) => s !== null),
    connectionState(user.id),
    docsSetupStatus(requestOriginOf(await headers())).catch(() => null),
  ]);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">Settings</h1>
        <p className="text-sm text-slate-500 mt-1">
          You are <strong>{user.name}</strong> ({user.email}).
        </p>
      </div>
      <GithubIntegration configured={configured} connection={connection} connected={params.connected === "1"} error={params.connect_error ?? null} />
      <GithubDocsSettingsForm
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
