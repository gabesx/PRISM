import type { Metadata } from "next";
import DocsView from "@/components/prism/docs/DocsView";
import { docTitle } from "@/lib/prism/docs/title";

export const dynamic = "force-dynamic";

/** The tab title is the open document's file name (from the address only: no GitHub or database call), else "GitHub Docs". */
export async function generateMetadata({ params }: { params: Promise<{ repoId: string; path?: string[] }> }): Promise<Metadata> {
  const { path } = await params;
  return { title: docTitle(path) };
}

/** One repository, and optionally one Markdown document in it: /prism/docs/{repositoryId}/{path/to/file.md}#heading */
export default async function Page({ params, searchParams }: { params: Promise<{ repoId: string; path?: string[] }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { repoId, path } = await params;
  return <DocsView repoId={repoId} docSegments={path?.map((s) => { try { return decodeURIComponent(s); } catch { return s; } })} searchParams={searchParams} />;
}
