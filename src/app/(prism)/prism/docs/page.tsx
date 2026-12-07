import type { Metadata } from "next";
import DocsView from "@/components/prism/docs/DocsView";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "GitHub Docs" };

/** GitHub Docs: connect GitHub, pick one of your repositories, read its Markdown. */
export default function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return <DocsView searchParams={searchParams} />;
}
