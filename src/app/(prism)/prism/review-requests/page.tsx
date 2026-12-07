import ViewPage from "@/components/prism/pulls/ViewPage";

export const dynamic = "force-dynamic";

export default function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return <ViewPage view="review-requests" searchParams={searchParams} />;
}
