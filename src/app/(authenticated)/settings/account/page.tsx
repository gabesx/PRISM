import { getCurrentUser } from "@/lib/auth";
import GithubIntegration from "@/components/account/GithubIntegration";
import { connectionState } from "@/lib/prism/docs/connection";
import { docsScope } from "@/lib/prism/docs/service";

export const dynamic = "force-dynamic";

type Search = { connected?: string; connect_error?: string };

/** The one personal page: link your own GitHub account so GitHub Docs lists what that account can read. */
export default async function AccountPage({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await getCurrentUser();
  if (!user) return null;
  const params = await searchParams;
  const [configured, connection] = await Promise.all([docsScope().then((s) => s !== null), connectionState(user.id)]);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">My GitHub account</h1>
        <p className="text-sm text-slate-500 mt-1">
          You are <strong>{user.name}</strong> ({user.email}).
        </p>
      </div>
      <GithubIntegration configured={configured} connection={connection} connected={params.connected === "1"} error={params.connect_error ?? null} />
    </div>
  );
}
