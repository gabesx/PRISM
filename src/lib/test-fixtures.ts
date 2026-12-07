import type { User } from "@prisma/client";

export function testUser(over: Partial<User> = {}): User {
  return {
    id: 1,
    name: "Actor",
    email: "actor@example.com",
    passwordHash: "x",
    role: "manager",
    extraPermissions: null,
    isActive: true,
    status: "active",
    sessionVersion: 0,
    mustChangePassword: false,
    performanceRolesScope: null,
    performanceTribesScope: null,
    performanceJiraUserIdsScope: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    deletedAt: null,
    ...over,
  };
}
