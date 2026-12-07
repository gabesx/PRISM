import { prisma } from "@/lib/db";
import { allowedAccountLogin } from "../flags";

// The installation GitHub Docs reads through: the ACTIVE installation of the trusted organisation (Settings > PRISM Integration). One lookup,
// used by the reader and by the admin status, so they cannot disagree about which installation counts.

export function contentsRead(stored: string | null): boolean {
  try {
    return (JSON.parse(stored ?? "{}") as Record<string, unknown>).contents === "read";
  } catch {
    return false;
  }
}

export type DocsInstallation = { org: string; installationId: string; contentsGranted: boolean };

export async function docsInstallation(): Promise<{ org: string; installation: DocsInstallation | null }> {
  const org = await allowedAccountLogin();
  if (!org) return { org: "", installation: null };
  const inst = await prisma.prismInstallation.findFirst({ where: { status: "active", accountLogin: { equals: org, mode: "insensitive" } }, select: { githubId: true, permissions: true } });
  return { org, installation: inst ? { org, installationId: inst.githubId.toString(), contentsGranted: contentsRead(inst.permissions) } : null };
}
