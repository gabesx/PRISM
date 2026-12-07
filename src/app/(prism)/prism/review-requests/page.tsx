import type { Metadata } from "next";
import ViewPage from "@/components/prism/pulls/ViewPage";
import { VIEW_TITLES } from "@/lib/prism/pulls/http";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: VIEW_TITLES["review-requests"] };

export default function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return <ViewPage view="review-requests" searchParams={searchParams} />;
}
