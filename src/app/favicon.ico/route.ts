import { NextRequest, NextResponse } from "next/server";
import { getShellBranding } from "@/lib/branding/shell";

/**
 * Some clients ask for /favicon.ico whatever the page says (crawlers, bookmarking tools, a browser with no page yet). Send
 * them to the same icon the pages declare: the saved favicon if there is one, otherwise the built-in one. Pages carry
 * exactly one icon link (see generateMetadata in layout.tsx), so there is no second declaration to compete with it.
 */
export async function GET(req: NextRequest) {
  const { faviconUrl } = await getShellBranding();
  return NextResponse.redirect(new URL(faviconUrl ?? "/default-favicon.ico", req.url), {
    status: 307,
    headers: { "Cache-Control": "no-cache" },
  });
}
