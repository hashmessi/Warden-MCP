import { NextResponse } from "next/server";

export type UserRole = "Viewer" | "Operator" | "Approver" | "Admin";

export type Permission =
  | "scans:read"
  | "scans:create"
  | "reports:read"
  | "reports:create"
  | "approvals:read"
  | "approvals:request"
  | "approvals:approve"
  | "approvals:deny"
  | "execution:execute"
  | "execution:rollback"
  | "audit:read"
  | "emergency:override";

export interface UserIdentity {
  id: string;
  username: string;
  role: UserRole;
  apiKey?: string;
}

const VALID_ROLES: readonly UserRole[] = ["Viewer", "Operator", "Approver", "Admin"];

export const ROLE_PERMISSIONS: Record<UserRole, readonly Permission[]> = {
  Viewer: ["scans:read", "reports:read", "approvals:read", "audit:read"],
  Operator: [
    "scans:read",
    "scans:create",
    "reports:read",
    "reports:create",
    "approvals:read",
    "approvals:request",
    "audit:read",
  ],
  Approver: [
    "scans:read",
    "reports:read",
    "approvals:read",
    "approvals:approve",
    "approvals:deny",
    "audit:read",
  ],
  Admin: [
    "scans:read",
    "scans:create",
    "reports:read",
    "reports:create",
    "approvals:read",
    "approvals:request",
    "approvals:approve",
    "approvals:deny",
    "execution:execute",
    "execution:rollback",
    "audit:read",
    "emergency:override",
  ],
};

export function hasPermission(role: UserRole, permission: Permission): boolean {
  const allowed = ROLE_PERMISSIONS[role];
  return allowed ? allowed.includes(permission) : false;
}

function isValidRole(value: string | null): value is UserRole {
  return value !== null && (VALID_ROLES as readonly string[]).includes(value);
}

export function authenticateRequest(
  req: Request,
  requiredPermission?: Permission
): { identity: UserIdentity } | { error: NextResponse } {
  const secret = process.env.DASHBOARD_SECRET;
  const providedSecret = req.headers.get("x-dashboard-secret");
  const rawUser = req.headers.get("x-warden-user")?.trim();
  const rawRole = req.headers.get("x-warden-role")?.trim() ?? null;
  const apiKey = req.headers.get("x-warden-api-key")?.trim();

  let identity: UserIdentity;

  if (secret) {
    if (!providedSecret || providedSecret !== secret) {
      return {
        error: NextResponse.json(
          { error: "Unauthorized: missing or invalid X-Dashboard-Secret header" },
          { status: 401 }
        ),
      };
    }
    const role: UserRole = isValidRole(rawRole) ? rawRole : "Admin";
    identity = {
      id: rawUser || "dashboard-admin",
      username: rawUser || "dashboard-admin",
      role,
      apiKey,
    };
  } else if (providedSecret !== null) {
    return {
      error: NextResponse.json(
        { error: "Unauthorized: invalid X-Dashboard-Secret header" },
        { status: 401 }
      ),
    };
  } else {
    const role: UserRole = isValidRole(rawRole) ? rawRole : "Viewer";
    const username = rawUser || (role === "Viewer" ? "anonymous-viewer" : `warden-${role.toLowerCase()}`);
    identity = {
      id: username,
      username,
      role,
      apiKey,
    };
  }

  if (requiredPermission && !hasPermission(identity.role, requiredPermission)) {
    return {
      error: NextResponse.json(
        { error: `Forbidden: role ${identity.role} lacks permission ${requiredPermission}` },
        { status: 403 }
      ),
    };
  }

  return { identity };
}
