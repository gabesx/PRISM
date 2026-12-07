import type { Metadata } from "next";
import ViewPage from "@/components/prism/pulls/ViewPage";
import { VIEW_TITLES } from "@/lib/prism/pulls/http";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: VIEW_TITLES["all"] };

/** PRISM home: the Pull Request List across every repository the person has a grant on. */
export default function PrismHomePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return <ViewPage view="all" searchParams={searchParams} />;
}
