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
