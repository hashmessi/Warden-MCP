import { randomUUID } from "crypto";
import type {
  PendingAction,
  ExecutionAction,
  ApprovalStatus,
  RiskTier,
  ApprovalSignature,
} from "./types.js";
import { hasPermission, isValidRole } from "../auth/rbac.js";
import { assertValidTransition } from "./state-machine.js";
import { AuditLogger } from "../audit/logger.js";
import { query } from "../db/postgres.js";

export interface ApproverInput {
  id: string;
  name: string;
  role: string;
  emergencyOverride?: boolean;
}

const DISALLOWED_AGENT_ACTORS = new Set(["autonomous-ai-agent", "mcp-client"]);

function mapRowToPendingAction(row: any): PendingAction {
  const rawSignatures = Array.isArray(row.approval_signatures) ? row.approval_signatures : [];
  return {
    token: row.token,
    scanId: row.scan_id,
    action: row.action as ExecutionAction,
    status: row.status as ApprovalStatus,
    riskTier: (row.risk_tier as RiskTier) || "LOW",
    requiredApprovals: typeof row.required_approvals === "number" ? row.required_approvals : 1,
    signatures: rawSignatures as ApprovalSignature[],
    requestedBy: row.requested_by || undefined,
    idempotencyKey: row.idempotency_key || undefined,
    executionId: row.execution_id || undefined,
    impactReport: row.impact_report || undefined,
    requestedAt: new Date(row.requested_at).toISOString(),
    resolvedAt: row.resolved_at ? new Date(row.resolved_at).toISOString() : undefined,
    resolvedBy: row.resolved_by || undefined,
  };
}

/**
 * Computes blast-radius risk tier and multi-approver quorum requirement.
 * LOW: 1, MEDIUM: 1, HIGH: 2, CRITICAL: 2 (2-of-3 approvers).
 */
export function computeRiskTierAndQuorum(
  impactReport?: Record<string, any>
): { riskTier: RiskTier; requiredApprovals: number } {
  if (!impactReport) {
    return { riskTier: "LOW", requiredApprovals: 1 };
  }

  const sections = impactReport.sections ?? {};
  const explicitRisk = sections.riskLevel as RiskTier | undefined;
  const totalRecords: number = sections.dataFound?.totalRecords ?? 0;
  const systems: string[] = Array.isArray(sections.dataFound?.systems)
    ? sections.dataFound.systems
    : [];

  if (explicitRisk === "CRITICAL" || totalRecords > 100 || systems.length >= 3) {
    return { riskTier: "CRITICAL", requiredApprovals: 2 };
  }
  if (
    explicitRisk === "HIGH" ||
    (totalRecords >= 50 && totalRecords <= 100) ||
    systems.includes("payment_ledger")
  ) {
    return { riskTier: "HIGH", requiredApprovals: 2 };
  }
  if (explicitRisk === "MEDIUM" || (totalRecords >= 10 && totalRecords < 50) || systems.length >= 2) {
    return { riskTier: "MEDIUM", requiredApprovals: 1 };
  }
  return { riskTier: "LOW", requiredApprovals: 1 };
}

function normalizeApprover(approver: string | ApproverInput): ApproverInput {
  if (typeof approver === "string") {
    const trimmed = approver.trim();
    if (DISALLOWED_AGENT_ACTORS.has(trimmed) || trimmed.startsWith("autonomous-")) {
      return { id: trimmed, name: trimmed, role: "Agent" };
    }
    return { id: trimmed, name: trimmed, role: "Approver" };
  }
  return approver;
}

/**
 * Creates a pending action with a unique approval token and risk-tiered quorum policy.
 * Writes APPROVAL_REQUESTED to the audit log.
 */
export async function createPendingAction(
  scanId: string,
  action: ExecutionAction,
  impactReport?: Record<string, any>,
  requestedBy = "mcp-client"
): Promise<PendingAction> {
  const token = randomUUID();
  const { riskTier, requiredApprovals } = computeRiskTierAndQuorum(impactReport);

  const rows = await query(
    `INSERT INTO approvals (token, scan_id, action, impact_report, risk_tier, required_approvals, requested_by) 
     VALUES ($1, $2, $3, $4, $5, $6, $7) 
     RETURNING *`,
    [
      token,
      scanId,
      action,
      impactReport ? JSON.stringify(impactReport) : null,
      riskTier,
      requiredApprovals,
      requestedBy,
    ]
  );

  const pending = mapRowToPendingAction(rows[0]);

  try {
    await AuditLogger.appendLog({
      action: "APPROVAL_REQUESTED",
      actor: requestedBy,
      subject: scanId,
      details: { token, action, riskTier, requiredApprovals },
    });
  } catch (err) {
    console.error("[approval] Failed to write audit log:", err);
  }

  return pending;
}

/**
 * Records an approver's cryptographic signature and transitions status to "approved"
 * once the action's required quorum is met. Enforces RBAC, Separation of Duties,
 * and duplicate-signature prevention.
 */
export async function approveAction(
  token: string,
  approver: string | ApproverInput = "dashboard-user"
): Promise<PendingAction> {
  const actor = normalizeApprover(approver);

  // Capability & RBAC check: autonomous agents and non-approver roles cannot approve
  if (DISALLOWED_AGENT_ACTORS.has(actor.id) || actor.id.startsWith("autonomous-")) {
    throw new Error(`Forbidden: autonomous actor '${actor.id}' lacks out-of-band human approval authority`);
  }
  if (!isValidRole(actor.role) || !hasPermission(actor.role, "approvals:approve")) {
    throw new Error(`Forbidden: role '${actor.role}' lacks permission 'approvals:approve'`);
  }

  const pending = await getApprovalByToken(token);
  if (!pending) throw new Error(`Approval token not found: ${token}`);
  if (pending.status !== "pending") {
    throw new Error(`Already processed: token is ${pending.status}`);
  }

  // Separation of Duties: requestor cannot approve their own request unless emergency override
  if (pending.requestedBy && pending.requestedBy === actor.id && !actor.emergencyOverride) {
    throw new Error(
      `Separation of Duties violation: requestor '${actor.id}' cannot approve their own action`
    );
  }

  if (pending.signatures.some((s) => s.approverId === actor.id)) {
    throw new Error(`Approver ${actor.id} has already signed this action`);
  }

  const signature: ApprovalSignature = {
    approverId: actor.id,
    approverName: actor.name,
    role: actor.role,
    signedAt: new Date().toISOString(),
  };

  const rows = await query(
    `UPDATE approvals
     SET
       approval_signatures = approval_signatures || $3::jsonb,
       status = CASE
         WHEN jsonb_array_length(approval_signatures || $3::jsonb) >= required_approvals THEN 'approved'
         ELSE 'pending'
       END,
       resolved_at = CASE
         WHEN jsonb_array_length(approval_signatures || $3::jsonb) >= required_approvals THEN NOW()
         ELSE resolved_at
       END,
       resolved_by = CASE
         WHEN jsonb_array_length(approval_signatures || $3::jsonb) >= required_approvals THEN $1
         ELSE resolved_by
       END
     WHERE token = $2 AND status = 'pending'
       AND NOT (approval_signatures @> $4::jsonb)
     RETURNING *`,
    [
      actor.id,
      token,
      JSON.stringify([signature]),
      JSON.stringify([{ approverId: actor.id }]),
    ]
  );

  if (rows.length === 0) {
    const current = await getApprovalByToken(token);
    if (current?.signatures.some((s) => s.approverId === actor.id)) {
      throw new Error(`Approver ${actor.id} has already signed this action`);
    }
    throw new Error(`Failed to approve: token may have been processed concurrently`);
  }

  const updated = mapRowToPendingAction(rows[0]);

  try {
    await AuditLogger.appendLog({
      action: updated.status === "approved" ? "QUORUM_SATISFIED" : "APPROVAL_RECORDED",
      actor: actor.id,
      subject: updated.scanId,
      details: {
        token,
        role: actor.role,
        signaturesCount: updated.signatures.length,
        requiredApprovals: updated.requiredApprovals,
        status: updated.status,
      },
    });
  } catch (err) {
    console.error("[approval] Failed to write audit log:", err);
  }

  return updated;
}

/**
 * Transitions a pending action to "denied".
 */
export async function denyAction(token: string, actor = "dashboard-user"): Promise<PendingAction> {
  const pending = await getApprovalByToken(token);
  if (!pending) throw new Error(`Approval token not found: ${token}`);
  if (pending.status !== "pending") {
    throw new Error(`Already processed: token is ${pending.status}`);
  }

  const rows = await query(
    `UPDATE approvals 
     SET status = 'denied', resolved_at = NOW(), resolved_by = $1
     WHERE token = $2 AND status = 'pending'
     RETURNING *`,
    [actor, token]
  );

  if (rows.length === 0) {
    throw new Error(`Failed to deny: token may have been processed concurrently`);
  }

  return mapRowToPendingAction(rows[0]);
}

/**
 * Transitions a pending action to "executed" or "rolled_back", enforcing valid state machine transitions.
 */
export async function updateActionStatus(
  token: string,
  status: "executed" | "rolled_back",
  executionId?: string
): Promise<PendingAction> {
  const current = await getApprovalByToken(token);
  if (!current) throw new Error(`Token not found: ${token}`);
  assertValidTransition(current.status, status);

  const params: any[] = [status, token];
  let queryStr = `UPDATE approvals SET status = $1 WHERE token = $2 RETURNING *`;

  if (executionId) {
    queryStr = `UPDATE approvals SET status = $1, execution_id = $3 WHERE token = $2 RETURNING *`;
    params.push(executionId);
  }

  const rows = await query(queryStr, params);
  if (rows.length === 0) throw new Error(`Token not found: ${token}`);
  return mapRowToPendingAction(rows[0]);
}

/**
 * Look up a pending action by its approval token.
 */
export async function getApprovalByToken(token: string): Promise<PendingAction | undefined> {
  const rows = await query(`SELECT * FROM approvals WHERE token = $1`, [token]);
  return rows.length > 0 ? mapRowToPendingAction(rows[0]) : undefined;
}

/**
 * Returns all actions in the store.
 */
export async function listPendingActions(): Promise<PendingAction[]> {
  const rows = await query(`SELECT * FROM approvals ORDER BY requested_at DESC`);
  return rows.map(mapRowToPendingAction);
}
