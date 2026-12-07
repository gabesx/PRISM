import { NextRequest, NextResponse } from "next/server";
import { hashPassword, permissionsFor, requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { AdminLockoutError, withAdminAccessGuard } from "@/lib/adminAccess";
import { revokeUserSessions } from "@/lib/sessions";
import { normalizeEmail } from "@/lib/accountId";
import { loadRoles, type RoleView } from "@/lib/roles/store";
import { roleKeyOf } from "@/lib/roles/session";
import { canAssignRole, canManageAccount } from "@/lib/roles/delegation";
const MIN_PASSWORD_LENGTH = 8;

function toClientUser(
  u: {
    id: number;
    name: string;
    email: string;
    role: string;
    extraPermissions: string | null;
    isActive: boolean;
    createdAt: Date;
  },
  roles: Map<string, RoleView>
) {
  // A custom role is judged by its base role (that is what it inherits); an unknown key is treated as a plain user.
  const known = roles.get(u.role);
  const baseRole = known?.baseRole ?? "user";
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    roleLabel: known?.label ?? u.role,
    baseRole,
    isActive: u.isActive,
    createdAt: u.createdAt.toISOString(),
    hasPerformanceAccess: permissionsFor({ role: baseRole, extraPermissions: u.extraPermissions } as never).includes("access_performance"),
  };
}

function extraPermissionsJson(
  current: string | null,
  grantPerformanceAccess: boolean | undefined
): string | null | undefined {
  if (grantPerformanceAccess === undefined) return undefined; // untouched
  let extras: string[] = [];
  if (current) {
    try {
      const parsed = JSON.parse(current);
      if (Array.isArray(parsed)) extras = parsed.filter((p) => typeof p === "string");
    } catch {
      // malformed — rebuild from scratch
    }
  }
  const set = new Set(extras);
  if (grantPerformanceAccess) set.add("access_performance");
  else set.delete("access_performance");
  return set.size > 0 ? JSON.stringify([...set]) : null;
}

export async function GET() {
  const actor = await requirePermission("manage_users");
  if (!actor) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  const users = await prisma.user.findMany({
    where: { deletedAt: null, status: "active" },
    orderBy: { name: "asc" },
  });
  const roles = await loadRoles();
  return NextResponse.json({ success: true, users: users.map((u) => toClientUser(u, roles)) });
}

export async function POST(req: NextRequest) {
  const actor = await requirePermission("manage_users");
  if (!actor) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: {
    name?: string;
    email?: string;
    role?: string;
    password?: string;
    grantPerformanceAccess?: boolean;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }

  const name = (body.name ?? "").trim();
  const email = normalizeEmail(body.email);
  const role = body.role ?? "manager";
  const password = body.password ?? "";
  if (!name || !email || !email.includes("@")) {
    return NextResponse.json(
      { success: false, message: "A name and a valid email are required." },
      { status: 422 }
    );
  }
  if (!(await loadRoles()).has(role)) {
    return NextResponse.json({ success: false, message: "Unknown role." }, { status: 422 });
  }
  const mayAssign = await canAssignRole(actor, role);
  if (!mayAssign.ok) return NextResponse.json({ success: false, message: mayAssign.message }, { status: 403 });
  if (password.length < MIN_PASSWORD_LENGTH) {
    return NextResponse.json(
      { success: false, message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` },
      { status: 422 }
    );
  }
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    return NextResponse.json(
      { success: false, message: "A user with that email already exists." },
      { status: 422 }
    );
  }

  const user = await prisma.user.create({
    data: {
      name,
      email,
      role,
      passwordHash: await hashPassword(password),
      // The admin picked this password, so the new user must replace it with
      // one only they know before reaching the app.
      mustChangePassword: true,
      extraPermissions: extraPermissionsJson(null, body.grantPerformanceAccess) ?? null,
    },
  });
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "users.created",
      details: JSON.stringify({ targetUserId: user.id, email, role }),
    },
  });
  return NextResponse.json({ success: true, user: toClientUser(user, await loadRoles()) });
}

export async function PATCH(req: NextRequest) {
  const actor = await requirePermission("manage_users");
  if (!actor) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: {
    id?: number;
    name?: string;
    email?: string;
    role?: string;
    isActive?: boolean;
    newPassword?: string;
    grantPerformanceAccess?: boolean;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }

  const id = Number(body.id);
  if (!Number.isInteger(id)) {
    return NextResponse.json({ success: false, message: "`id` is required." }, { status: 422 });
  }
  const target = await prisma.user.findFirst({ where: { id, deletedAt: null } });
  if (!target) {
    return NextResponse.json({ success: false, message: "User not found." }, { status: 404 });
  }

  // Delegation guard: a non-admin cannot touch an account that holds administration rights.
  const mayManage = await canManageAccount(actor, target);
  if (!mayManage.ok) return NextResponse.json({ success: false, message: mayManage.message }, { status: 403 });

  // Lockout guards
  if (id === actor.id) {
    if (body.role !== undefined && body.role !== roleKeyOf(actor)) {
      return NextResponse.json(
        { success: false, message: "You can't change your own role." },
        { status: 422 }
      );
    }
    if (body.isActive === false) {
      return NextResponse.json(
        { success: false, message: "You can't deactivate your own account." },
        { status: 422 }
      );
    }
  }
  const demotingAdmin =
    target.role === "admin" && body.role !== undefined && body.role !== "admin";
  const deactivatingAdmin = target.role === "admin" && body.isActive === false;
  const reducesAdmins = demotingAdmin || deactivatingAdmin;

  const data: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const name = body.name.trim();
    if (!name) {
      return NextResponse.json({ success: false, message: "Name can't be empty." }, { status: 422 });
    }
    data.name = name;
  }
  if (body.email !== undefined) {
    const email = normalizeEmail(body.email);
    if (!email.includes("@")) {
      return NextResponse.json({ success: false, message: "Invalid email." }, { status: 422 });
    }
    const clash = await prisma.user.findFirst({ where: { email, id: { not: id } } });
    if (clash) {
      return NextResponse.json(
        { success: false, message: "A user with that email already exists." },
        { status: 422 }
      );
    }
    data.email = email;
  }
  if (body.role !== undefined) {
    if (!(await loadRoles()).has(body.role)) {
      return NextResponse.json({ success: false, message: "Unknown role." }, { status: 422 });
    }
    if (body.role !== target.role) {
      const mayAssign = await canAssignRole(actor, body.role);
      if (!mayAssign.ok) return NextResponse.json({ success: false, message: mayAssign.message }, { status: 403 });
    }
    data.role = body.role;
  }
  if (body.isActive !== undefined) data.isActive = Boolean(body.isActive);
  const extras = extraPermissionsJson(target.extraPermissions, body.grantPerformanceAccess);
  if (extras !== undefined) data.extraPermissions = extras;

  let passwordReset = false;
  if (body.newPassword !== undefined && body.newPassword !== "") {
    if (body.newPassword.length < MIN_PASSWORD_LENGTH) {
      return NextResponse.json(
        { success: false, message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` },
        { status: 422 }
      );
    }
    data.passwordHash = await hashPassword(body.newPassword);
    // An admin reset must sign the target out everywhere and make them pick
    // their own password before they can use the app again.
    data.sessionVersion = { increment: 1 };
    data.mustChangePassword = true;
    passwordReset = true;
  }

  let updated;
  try {
    // Demoting or deactivating an admin is checked and written in one transaction under the admin-access lock, so two admins
    // cannot remove each other's access at the same moment (the old count-then-update check could be raced).
    updated = reducesAdmins
      ? await withAdminAccessGuard(
          [{ userId: target.id, ...(body.role !== undefined ? { role: body.role } : {}), ...(body.isActive !== undefined ? { isActive: Boolean(body.isActive) } : {}) }],
          (tx) => tx.user.update({ where: { id }, data })
        )
      : await prisma.user.update({ where: { id }, data });
  } catch (error) {
    if (error instanceof AdminLockoutError) {
      return NextResponse.json({ success: false, message: error.message }, { status: 422 });
    }
    throw error;
  }
  // A reset password or a deactivated account ends that user's sessions now, not at their next request's version check.
  if (passwordReset || body.isActive === false) await revokeUserSessions(id);
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: passwordReset ? "users.password_reset" : "users.updated",
      // never log password material — field names only
      details: JSON.stringify({
        targetUserId: id,
        fields: Object.keys(data).filter((k) => k !== "passwordHash"),
        passwordReset,
      }),
    },
  });
  return NextResponse.json({ success: true, user: toClientUser(updated, await loadRoles()) });
}
