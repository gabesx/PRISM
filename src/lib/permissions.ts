// Cookie-free on purpose.
//
// There is no sign-in, role or per-user permission: PRISM runs behind the catalogue, which authenticates people. Everyone the catalogue lets
// through may use every part of PRISM, including the integration settings.

const ALL = ["prism_access", "prism_comment", "prism_manage"];

export function permissionsFor(_user?: unknown): string[] {
  return ALL;
}

export function hasPermission(_user: unknown, permission: string): boolean {
  return ALL.includes(permission);
}
