import DocsView from "@/components/prism/docs/DocsView";

export const dynamic = "force-dynamic";

/** GitHub Docs: connect GitHub, pick one of your repositories, read its Markdown. */
export default function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return <DocsView searchParams={searchParams} />;
}
