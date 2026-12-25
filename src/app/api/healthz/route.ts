import { NextResponse } from "next/server";
import { isAlive } from "@/lib/liveness";

// Is this server alive? Asked by the container's health check (docker/Dockerfile.web), which has no identity, so this route is deliberately outside the
// identity gate. In exchange it says "ok" or "not ok" and nothing else: no version, no reason, no name of what failed. For details there is
// /api/prism/health, for people who may see them.

export const dynamic = "force-dynamic";

export async function GET() {
  const ok = await isAlive();
  return new NextResponse(ok ? "ok" : "not ok", { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });
}
