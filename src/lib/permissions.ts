import type { User } from "@prisma/client";

// Cookie-free on purpose. Session code (`next/headers`) must stay in `auth.ts`.
//
// There are no roles or per-user permissions: every signed-in account may use PRISM (open it, read every onboarded repository, comment). The only
// distinction left is the `admin` role, which also administers the integration and the application settings.

const EVERYONE = ["prism_access", "prism_comment"];
const ADMIN = ["manage_settings", "prism_manage"];

export function permissionsFor(user: Pick<User, "role">): string[] {
  return user.role === "admin" ? [...EVERYONE, ...ADMIN] : EVERYONE;
}

export function hasPermission(user: Pick<User, "role">, permission: string): boolean {
  return permissionsFor(user).includes(permission);
}
