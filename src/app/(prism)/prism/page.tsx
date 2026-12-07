import ViewPage from "@/components/prism/pulls/ViewPage";

export const dynamic = "force-dynamic";

/** PRISM home: the Pull Request List across every repository the person has a grant on. */
export default function PrismHomePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return <ViewPage view="all" searchParams={searchParams} />;
}
