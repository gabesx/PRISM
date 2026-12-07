import { headers } from "next/headers";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { getAllSettings } from "@/lib/settings";
import { requestOriginOf } from "@/lib/prism/docs/credentials";
import { docsSetupStatus } from "@/lib/prism/docs/status";
import GithubDocsStatus from "@/components/prism/docs/GithubDocsStatus";
import GithubDocsSettingsForm from "@/components/settings/GithubDocsSettingsForm";
import { SettingsPageHeader } from "@/components/settings/ui";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const user = await getCurrentUser();
  if (!user) return null; // layout already redirects
  if (!hasPermission(user, "manage_settings")) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="text-sm text-slate-500 mt-2">General is available to admins, and to roles given General in Roles & Access.</p>
      </div>
    );
  }
  const settings = await getAllSettings();
  const docsStatus = await docsSetupStatus(requestOriginOf(await headers())).catch(() => null);
  return (
    <div>
      <SettingsPageHeader title="General">GitHub Docs connection for PRISM.</SettingsPageHeader>
      <GithubDocsSettingsForm
        clientId={String(settings["prism.docs.client_id"] ?? "")}
        userLinkEnabled={Boolean(settings["prism.docs.user_link_enabled"])}
        clientSecretSaved={Boolean(settings["prism.docs.client_secret"])}
        readOnly={false}
        status={docsStatus ? <GithubDocsStatus status={docsStatus} /> : null}
      />
    </div>
  );
}
