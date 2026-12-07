import { cache } from "react";
import { headers } from "next/headers";
import type { User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hasPermission, permissionsFor } from "@/lib/permissions";

export { hasPermission, permissionsFor };

// PRISM has no login. It runs behind the catalogue, which authenticates people and forwards who they are in request headers. The application must
// only be reachable through the catalogue: the header is trusted as is. Header names are configurable.
//   PRISM_USER_EMAIL_HEADER  default "x-forwarded-email" (required for a person to be recognised)
//   PRISM_USER_NAME_HEADER   default "x-forwarded-user"  (optional display name; the email's local part is used when absent)
// Outside production, PRISM_DEV_USER_EMAIL / PRISM_DEV_USER_NAME stand in when the header is missing, so the app can be tried locally.

const EMAIL_HEADER = (process.env.PRISM_USER_EMAIL_HEADER || "x-forwarded-email").toLowerCase();
const NAME_HEADER = (process.env.PRISM_USER_NAME_HEADER || "x-forwarded-user").toLowerCase();
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

/** The person the catalogue says is calling, created on first sight. Null when no (valid) identity header came with the request. */
export const getCurrentUser = cache(async (): Promise<User | null> => {
  const h = await headers();
  let email = h.get(EMAIL_HEADER)?.trim().toLowerCase() ?? "";
  let name = h.get(NAME_HEADER)?.trim() ?? "";
  if (!email && process.env.NODE_ENV !== "production") {
    email = process.env.PRISM_DEV_USER_EMAIL?.trim().toLowerCase() ?? "";
    name = process.env.PRISM_DEV_USER_NAME?.trim() ?? "";
  }
  if (!EMAIL.test(email)) return null;
  const display = (name || email.split("@")[0]).slice(0, 120);
  const existing = await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } } });
  if (existing) {
    if (!existing.isActive || existing.status !== "active" || existing.deletedAt) return null;
    if (name && existing.name !== display) return prisma.user.update({ where: { id: existing.id }, data: { name: display } });
    return existing;
  }
  try {
    return await prisma.user.create({ data: { name: display, email, role: "user" } });
  } catch {
    // two first requests raced on the unique email: the other one created the row
    return prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } } });
  }
});

/** The person making the request, or null. `permission` is accepted for call-site clarity: everyone the catalogue admits holds every permission. */
export async function requirePermission(permission: string): Promise<User | null> {
  const user = await getCurrentUser();
  return user && hasPermission(user, permission) ? user : null;
}
