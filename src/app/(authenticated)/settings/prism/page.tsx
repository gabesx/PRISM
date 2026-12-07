import { headers } from "next/headers";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import PrismSettings from "@/components/prism/PrismSettings";
import { hasCapability } from "@/lib/prism/access";
import { healthSnapshot } from "@/lib/prism/installations";
import { getAllSettings } from "@/lib/settings";
import { requestOriginOf } from "@/lib/prism/docs/credentials";
import { docsSetupStatus } from "@/lib/prism/docs/status";
import GithubDocsStatus from "@/components/prism/docs/GithubDocsStatus";
import GithubDocsSettingsForm from "@/components/settings/GithubDocsSettingsForm";

export const dynamic = "force-dynamic";

export default async function PrismSettingsPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!hasCapability(user, "prism_manage")) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="text-sm text-slate-500 mt-2">PRISM Integration is for administrators of the GitHub integration.</p>
      </div>
    );
  }
  const settings = await getAllSettings();
  const docsStatus = await docsSetupStatus(requestOriginOf(await headers())).catch(() => null);
  return (
    <div className="space-y-6">
      <GithubDocsSettingsForm
        clientId={String(settings["prism.docs.client_id"] ?? "")}
        userLinkEnabled={Boolean(settings["prism.docs.user_link_enabled"])}
        clientSecretSaved={Boolean(settings["prism.docs.client_secret"])}
        readOnly={!hasPermission(user, "prism_manage")}
        status={docsStatus ? <GithubDocsStatus status={docsStatus} /> : null}
      />
      <PrismSettings initialHealth={await healthSnapshot()} />
    </div>
  );
}
