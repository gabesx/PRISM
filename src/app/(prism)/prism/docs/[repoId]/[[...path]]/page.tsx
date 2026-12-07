import DocsView from "@/components/prism/docs/DocsView";

export const dynamic = "force-dynamic";

/** One repository, and optionally one Markdown document in it: /prism/docs/{repositoryId}/{path/to/file.md}#heading */
export default async function Page({ params, searchParams }: { params: Promise<{ repoId: string; path?: string[] }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { repoId, path } = await params;
  return <DocsView repoId={repoId} docSegments={path?.map((s) => { try { return decodeURIComponent(s); } catch { return s; } })} searchParams={searchParams} />;
}
