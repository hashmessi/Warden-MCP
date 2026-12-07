import type { Permission, UserIdentity, UserRole } from "./types.js";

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

export function isValidRole(value: string | undefined): value is UserRole {
  return value !== undefined && (VALID_ROLES as readonly string[]).includes(value);
}

export function hasPermission(role: UserRole, permission: Permission): boolean {
  const allowed = ROLE_PERMISSIONS[role];
  return allowed ? allowed.includes(permission) : false;
}

function getHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | undefined {
  const target = name.toLowerCase();
  for (const [key, val] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      if (Array.isArray(val)) return val[0];
      return val;
    }
  }
  return undefined;
}

/**
 * Resolves a UserIdentity from incoming HTTP/control-plane headers.
 * Fails closed to the lowest-privilege "Viewer" role when headers are absent or invalid.
 */
export function resolveIdentityFromRequest(
  headers: Record<string, string | string[] | undefined>
): UserIdentity {
  const secret = process.env.DASHBOARD_SECRET;
  const providedSecret = getHeader(headers, "x-dashboard-secret");
  const rawUser = getHeader(headers, "x-warden-user")?.trim();
  const rawRole = getHeader(headers, "x-warden-role")?.trim();
  const apiKey = getHeader(headers, "x-warden-api-key")?.trim();

  // When DASHBOARD_SECRET is configured, require a matching secret before trusting role headers
  if (secret) {
    if (providedSecret && providedSecret === secret) {
      const role: UserRole = isValidRole(rawRole) ? rawRole : "Admin";
      return {
        id: rawUser || "dashboard-admin",
        username: rawUser || "dashboard-admin",
        role,
        apiKey,
      };
    }
    return {
      id: rawUser || "anonymous-viewer",
      username: rawUser || "anonymous-viewer",
      role: "Viewer",
      apiKey,
    };
  }

  const role: UserRole = isValidRole(rawRole) ? rawRole : "Viewer";
  const username = rawUser || (role === "Viewer" ? "anonymous-viewer" : `warden-${role.toLowerCase()}`);

  return {
    id: username,
    username,
    role,
    apiKey,
  };
}
