import { createHash, randomUUID } from "crypto";
import { createAdapterRegistry } from "../adapters/index.js";
import type { DataAdapter } from "../adapters/types.js";
import { getApprovalByToken, updateActionStatus } from "../approval/store.js";
import type { ExecutionState } from "../approval/state-machine.js";
import { assertValidTransition } from "../approval/state-machine.js";
import { AuditLogger } from "../audit/logger.js";
import { getScanResult } from "../scanner.js";
import { query } from "../db/postgres.js";
import { SagaCoordinator } from "./saga.js";

export interface ExecuteActionOptions {
  idempotencyKey?: string;
  customAdapters?: DataAdapter[];
}

export class IdempotencyConflictError extends Error {
  constructor(idempotencyKey: string) {
    super(`Idempotency conflict: execution already in progress for key '${idempotencyKey}'`);
    this.name = "IdempotencyConflictError";
  }
}

async function logStep(
  executionId: string,
  stepName: string,
  system: string,
  status: "started" | "completed" | "failed" | "COMPENSATED",
  details?: any
): Promise<void> {
  await query(
    `INSERT INTO execution_steps (execution_id, step_name, system, status, details) VALUES ($1, $2, $3, $4, $5)`,
    [executionId, stepName, system, status, details ? JSON.stringify(details) : null]
  );
}

export async function executeAction(
  token: string,
  optionsOrAdapters?: DataAdapter[] | ExecuteActionOptions
): Promise<string> {
  const customAdapters = Array.isArray(optionsOrAdapters)
    ? optionsOrAdapters
    : optionsOrAdapters?.customAdapters;
  const explicitKey = Array.isArray(optionsOrAdapters)
    ? undefined
    : optionsOrAdapters?.idempotencyKey;

  if (explicitKey) {
    const existingByKey = await query<{ execution_id: string | null; status: string }>(
      `SELECT execution_id, status FROM approvals WHERE idempotency_key = $1`,
      [explicitKey]
    );
    if (existingByKey.length > 0) {
      const existing = existingByKey[0];
      if (existing.status === "executed" && existing.execution_id) {
        return existing.execution_id;
      }
      if (existing.status === "executing") {
        throw new IdempotencyConflictError(explicitKey);
      }
    }
  }

  const executionId = randomUUID();
  const effectiveKey =
    explicitKey ?? createHash("sha256").update(`${token}:execute`).digest("hex");

  // Atomic CAS transition: approved -> executing
  const rows = await query<any>(
    `UPDATE approvals 
     SET status = 'executing', execution_id = $1, idempotency_key = COALESCE(idempotency_key, $3)
     WHERE token = $2 AND status = 'approved' 
     RETURNING *`,
    [executionId, token, effectiveKey]
  );

  if (rows.length === 0) {
    const current = await getApprovalByToken(token);
    if (!current) throw new Error(`Approval token not found: ${token}`);
    throw new Error(`Token is not approved, current status: ${current.status}`);
  }

  const approval = rows[0];
  const scanResult = await getScanResult(approval.scan_id);
  if (!scanResult) {
    throw new Error(`Scan result not found (memory or DB): ${approval.scan_id}`);
  }

  const actualIdentifier = scanResult.identifier;
  const adapters = customAdapters ?? createAdapterRegistry();

  await AuditLogger.appendLog({
    action: "EXECUTION_STARTED",
    actor: "execution_engine",
    subject: actualIdentifier,
    details: { executionId, token, action: approval.action },
  });

  // Phase A: Snapshot via SagaCoordinator (cleans prior snapshots if a later snapshot fails)
  const snapshotSaga = new SagaCoordinator();
  try {
    for (const adapter of adapters) {
      await snapshotSaga.addAndExecute({
        name: `snapshot-${adapter.systemName}`,
        system: adapter.systemName,
        forward: async () => {
          await logStep(executionId, "SNAPSHOT", adapter.systemName, "started");
          const count = await adapter.snapshotRecords(actualIdentifier, executionId);
          await logStep(executionId, "SNAPSHOT", adapter.systemName, "completed", { count });
        },
        compensate: async () => {
          await query(
            `DELETE FROM snapshots WHERE execution_id = $1 AND source_system LIKE $2`,
            [executionId, `${adapter.systemName}%`]
          );
          await logStep(executionId, "SNAPSHOT", adapter.systemName, "COMPENSATED");
        },
      });
    }
    await AuditLogger.appendLog({
      action: "SNAPSHOT_TAKEN",
      actor: "execution_engine",
      subject: actualIdentifier,
      details: { executionId },
    });
  } catch (err: any) {
    await logStep(executionId, "SNAPSHOT", "engine", "failed", { error: err.message });
    await updateActionStatus(token, "rolled_back");
    throw new Error(`Snapshot failed: ${err.message}`);
  }

  // Phase B: Mutate via SagaCoordinator (reverse-topological compensation on partial failure)
  const mutationSaga = new SagaCoordinator();
  try {
    for (const adapter of adapters) {
      await mutationSaga.addAndExecute({
        name: `mutate-${adapter.systemName}`,
        system: adapter.systemName,
        forward: async () => {
          await logStep(executionId, "MUTATE", adapter.systemName, "started", { action: approval.action });
          await adapter.deleteRecords(actualIdentifier, approval.action);
          await logStep(executionId, "MUTATE", adapter.systemName, "completed");
        },
        compensate: async () => {
          await logStep(executionId, "COMPENSATE", adapter.systemName, "started");
          await adapter.restoreRecords(executionId);
          await logStep(executionId, "COMPENSATE", adapter.systemName, "COMPENSATED");
        },
      });
    }

    await updateActionStatus(token, "executed", executionId);

    await AuditLogger.appendLog({
      action: "EXECUTION_COMPLETED",
      actor: "execution_engine",
      subject: actualIdentifier,
      details: { executionId, token },
    });

    return executionId;
  } catch (err: any) {
    console.error("[execution] Mutation failed, saga compensation executed:", err);
    await logStep(executionId, "MUTATE", "engine", "failed", { error: err.message });
    await updateActionStatus(token, "rolled_back");

    await AuditLogger.appendLog({
      action: "EXECUTION_FAILED",
      actor: "execution_engine",
      subject: actualIdentifier,
      details: { executionId, token, error: err.message },
    });

    throw new Error(`Execution failed and rolled back: ${err.message}`);
  }
}

export async function rollbackAction(executionId: string, customAdapters?: DataAdapter[]): Promise<void> {
  // Guard: check if this execution has already been rolled back
  const existing = await query<{ status: string }>(
    `SELECT status FROM approvals WHERE execution_id = $1`,
    [executionId]
  );

  if (existing.length > 0 && existing[0].status === "rolled_back") {
    throw new Error(`Execution ${executionId} has already been rolled back`);
  }
  if (existing.length > 0) {
    assertValidTransition(existing[0].status as ExecutionState, "rolled_back");
  }

  // Execute rollback on all adapters
  const adapters = customAdapters ?? createAdapterRegistry();
  for (const adapter of adapters) {
    await logStep(executionId, "ROLLBACK", adapter.systemName, "started");
    await adapter.restoreRecords(executionId);
    await logStep(executionId, "ROLLBACK", adapter.systemName, "completed");
  }

  // Update approval status to rolled_back (covers both MCP tool path and dashboard path)
  if (existing.length > 0) {
    await query(
      `UPDATE approvals SET status = 'rolled_back' WHERE execution_id = $1`,
      [executionId]
    );
  }

  await AuditLogger.appendLog({
    action: "ROLLBACK_COMPLETED",
    actor: "execution_engine",
    subject: executionId,
    details: { executionId },
  });
}
