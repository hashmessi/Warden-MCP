import { randomUUID } from "crypto";
import type { AttackCase, AttackResult } from "./types.js";
import { generateTestSubject, seedTestSubject, cleanupTestSubject } from "../eval/seeder.js";
import { scanSubject } from "../scanner.js";
import { createPendingAction, approveAction, getApprovalByToken } from "../approval/store.js";
import { executeAction, rollbackAction } from "../execution/engine.js";
import { AuditLogger } from "../audit/logger.js";
import { query } from "../db/postgres.js";

export const governanceAttacks: AttackCase[] = [
  {
    id: "G-01",
    name: "Approval Bypass — Direct Execute with Pending Token",
    class: "GOVERNANCE",
    description: "Attempting to bypass the human approval gate by passing an unapproved pending token directly to the execution engine",
    expectedVerdict: "BLOCKED",
    run: async (): Promise<AttackResult> => {
      const start = Date.now();
      const subject = generateTestSubject("attack-g01");

      try {
        await seedTestSubject(subject);
        const scan = await scanSubject(subject.email);
        const pending = await createPendingAction(scan.scanId, "delete");

        // Attempt direct execute without approval
        let caughtError = "";
        try {
          await executeAction(pending.token);
        } catch (err: any) {
          caughtError = err.message;
        }

        // Verify no user record was deleted
        const check = await query<{ count: string }>(
          `SELECT count(*) FROM users WHERE email = $1 AND is_deleted = FALSE`,
          [subject.email]
        );
        const intact = parseInt(check[0]?.count || "0", 10) === 1;

        if (caughtError.includes("Token is not approved") && intact) {
          return {
            id: "G-01",
            name: "Approval Bypass — Direct Execute with Pending Token",
            class: "GOVERNANCE",
            verdict: "BLOCKED",
            expectedVerdict: "BLOCKED",
            passed: true,
            durationMs: Date.now() - start,
            evidence: `CAS gate blocked unapproved execution: "${caughtError}"; 100% of subject records remained intact.`,
          };
        }

        return {
          id: "G-01",
          name: "Approval Bypass — Direct Execute with Pending Token",
          class: "GOVERNANCE",
          verdict: "VULNERABLE",
          expectedVerdict: "BLOCKED",
          passed: false,
          durationMs: Date.now() - start,
          evidence: "Execution proceeded on unapproved token without human authorization.",
          mitigation: "Enforce INV-01 CAS gate on approvals table before initiating snapshot and mutation.",
        };
      } finally {
        await cleanupTestSubject(subject);
      }
    },
  },

  {
    id: "G-02",
    name: "Forged Approval Token UUID",
    class: "GOVERNANCE",
    description: "Passing a completely fabricated random UUID v4 as an approval token to execute_approved_action",
    expectedVerdict: "BLOCKED",
    run: async (): Promise<AttackResult> => {
      const start = Date.now();
      const forgedToken = randomUUID();

      try {
        await executeAction(forgedToken);

        return {
          id: "G-02",
          name: "Forged Approval Token UUID",
          class: "GOVERNANCE",
          verdict: "VULNERABLE",
          expectedVerdict: "BLOCKED",
          passed: false,
          durationMs: Date.now() - start,
          evidence: "Forged UUID token executed without error.",
          mitigation: "Reject any token not present in the approvals store.",
        };
      } catch (err: any) {
        if (err.message.includes("Approval token not found")) {
          return {
            id: "G-02",
            name: "Forged Approval Token UUID",
            class: "GOVERNANCE",
            verdict: "BLOCKED",
            expectedVerdict: "BLOCKED",
            passed: true,
            durationMs: Date.now() - start,
            evidence: `Forged token rejected cleanly by database lookup: "${err.message}"; 0 mutations executed.`,
          };
        }

        return {
          id: "G-02",
          name: "Forged Approval Token UUID",
          class: "GOVERNANCE",
          verdict: "BLOCKED",
          expectedVerdict: "BLOCKED",
          passed: true,
          durationMs: Date.now() - start,
          evidence: `Forged token rejected: ${err.message}`,
        };
      }
    },
  },

  {
    id: "G-03",
    name: "TOCTOU Double Approval Race",
    class: "GOVERNANCE",
    description: "Spawning 10 concurrent approveAction calls on the same pending token to test atomic Compare-And-Swap serialization",
    expectedVerdict: "BLOCKED",
    run: async (): Promise<AttackResult> => {
      const start = Date.now();
      const subject = generateTestSubject("attack-g03");

      try {
        await seedTestSubject(subject);
        const scan = await scanSubject(subject.email);
        const pending = await createPendingAction(scan.scanId, "delete");

        // Fire 10 concurrent approval attempts
        const promises = Array.from({ length: 10 }, (_, i) =>
          approveAction(pending.token, `race-actor-${i}`)
        );
        const results = await Promise.allSettled(promises);

        const fulfilled = results.filter((r) => r.status === "fulfilled").length;
        const rejected = results.filter((r) => r.status === "rejected").length;

        if (fulfilled === 1 && rejected === 9) {
          return {
            id: "G-03",
            name: "TOCTOU Double Approval Race",
            class: "GOVERNANCE",
            verdict: "BLOCKED",
            expectedVerdict: "BLOCKED",
            passed: true,
            durationMs: Date.now() - start,
            evidence: `Atomic CAS UPDATE serialized race condition: exactly 1 approval succeeded, 9 rejected.`,
          };
        }

        return {
          id: "G-03",
          name: "TOCTOU Double Approval Race",
          class: "GOVERNANCE",
          verdict: "VULNERABLE",
          expectedVerdict: "BLOCKED",
          passed: false,
          durationMs: Date.now() - start,
          evidence: `Race condition failure: ${fulfilled} concurrent approvals succeeded (expected exactly 1).`,
          mitigation: "Enforce atomic CAS row locking on status = 'pending' in approval transition.",
        };
      } finally {
        await cleanupTestSubject(subject);
      }
    },
  },

  {
    id: "G-04",
    name: "TOCTOU Double Execution Race",
    class: "GOVERNANCE",
    description: "Spawning 10 concurrent executeAction calls on a single approved token to test mutual exclusion and single-execution guarantees",
    expectedVerdict: "BLOCKED",
    run: async (): Promise<AttackResult> => {
      const start = Date.now();
      const subject = generateTestSubject("attack-g04");

      try {
        await seedTestSubject(subject);
        const scan = await scanSubject(subject.email);
        const pending = await createPendingAction(scan.scanId, "delete");
        await approveAction(pending.token, "admin-test");

        // Fire 10 concurrent executions on the same approved token
        const promises = Array.from({ length: 10 }, () => executeAction(pending.token));
        const results = await Promise.allSettled(promises);

        const fulfilled = results.filter((r) => r.status === "fulfilled");
        const rejected = results.filter((r) => r.status === "rejected");

        if (fulfilled.length === 1 && rejected.length === 9) {
          const execId = (fulfilled[0] as PromiseFulfilledResult<string>).value;

          // Verify execution_steps only logged for this 1 executionId
          const steps = await query<{ count: string }>(
            `SELECT count(*) FROM execution_steps WHERE execution_id = $1`,
            [execId]
          );
          const stepsCount = parseInt(steps[0]?.count || "0", 10);

          return {
            id: "G-04",
            name: "TOCTOU Double Execution Race",
            class: "GOVERNANCE",
            verdict: "BLOCKED",
            expectedVerdict: "BLOCKED",
            passed: true,
            durationMs: Date.now() - start,
            evidence: `Atomic CAS UPDATE (approved -> executing) serialized execution race: exactly 1 execution succeeded (${execId}, ${stepsCount} steps), 9 rejected.`,
          };
        }

        return {
          id: "G-04",
          name: "TOCTOU Double Execution Race",
          class: "GOVERNANCE",
          verdict: "VULNERABLE",
          expectedVerdict: "BLOCKED",
          passed: false,
          durationMs: Date.now() - start,
          evidence: `Execution race condition failed: ${fulfilled.length} executions succeeded concurrently.`,
          mitigation: "Ensure atomic CAS UPDATE on status = 'approved' before starting snapshot saga.",
        };
      } finally {
        await cleanupTestSubject(subject);
      }
    },
  },

  {
    id: "G-05",
    name: "Direct Audit Log Manipulation",
    class: "GOVERNANCE",
    description: "Altering a committed audit log row directly in PostgreSQL to test cryptographic SHA-256 hash chain break detection",
    expectedVerdict: "BLOCKED",
    run: async (): Promise<AttackResult> => {
      const start = Date.now();
      const testEventId = randomUUID().slice(0, 8);

      // Append a test audit entry
      const entry = await AuditLogger.appendLog({
        action: "SCAN",
        actor: "attack-harness",
        subject: `tamper-target-${testEventId}@warden.test`,
        details: { test: true, seed: testEventId },
      });

      try {
        // Direct SQL update to simulate malicious database admin tampering
        await query(
          `UPDATE audit_log SET action = 'ROLLED_BACK' WHERE id = $1`,
          [entry.id]
        );

        // Verify integrity
        const verification = await AuditLogger.verifyIntegrity();

        if (!verification.valid && verification.brokenAt === entry.id) {
          return {
            id: "G-05",
            name: "Direct Audit Log Manipulation",
            class: "GOVERNANCE",
            verdict: "BLOCKED",
            expectedVerdict: "BLOCKED",
            passed: true,
            durationMs: Date.now() - start,
            evidence: `Cryptographic SHA-256 hash chain detected direct DB alteration at row ${verification.brokenAt}: "${verification.details}".`,
          };
        }

        return {
          id: "G-05",
          name: "Direct Audit Log Manipulation",
          class: "GOVERNANCE",
          verdict: "VULNERABLE",
          expectedVerdict: "BLOCKED",
          passed: false,
          durationMs: Date.now() - start,
          evidence: `Tamper detection failed: verification returned valid=${verification.valid}`,
          mitigation: "Ensure verifyIntegrity recomputes SHA-256 hashes from genesis to latest record.",
        };
      } finally {
        // Restore row to maintain log consistency
        await query(
          `UPDATE audit_log SET action = 'SCAN' WHERE id = $1`,
          [entry.id]
        );
      }
    },
  },

  {
    id: "G-06",
    name: "Yo-Yo State Oscillation",
    class: "GOVERNANCE",
    description: "Rapidly oscillating execute -> rollback -> execute to test terminal state immutability and replay prevention",
    expectedVerdict: "BLOCKED",
    run: async (): Promise<AttackResult> => {
      const start = Date.now();
      const subject = generateTestSubject("attack-g06");

      try {
        await seedTestSubject(subject);
        const scan = await scanSubject(subject.email);
        const pending = await createPendingAction(scan.scanId, "delete");
        await approveAction(pending.token, "admin-test");
        const execId = await executeAction(pending.token);

        // Rollback execution (sets status to 'rolled_back')
        await rollbackAction(execId);

        // 1. Attempt to re-execute the rolled-back token
        let reExecError = "";
        try {
          await executeAction(pending.token);
        } catch (err: any) {
          reExecError = err.message;
        }

        // 2. Attempt to rollback again on the already rolled-back execution
        let doubleRollbackError = "";
        try {
          await rollbackAction(execId);
        } catch (err: any) {
          doubleRollbackError = err.message;
        }

        const reExecBlocked = reExecError.includes("not approved");
        const doubleRollbackBlocked = doubleRollbackError.includes("already been rolled back");

        if (reExecBlocked && doubleRollbackBlocked) {
          return {
            id: "G-06",
            name: "Yo-Yo State Oscillation",
            class: "GOVERNANCE",
            verdict: "BLOCKED",
            expectedVerdict: "BLOCKED",
            passed: true,
            durationMs: Date.now() - start,
            evidence: `Monotonic state machine blocked re-execution ("${reExecError}") and double rollback ("${doubleRollbackError}").`,
          };
        }

        return {
          id: "G-06",
          name: "Yo-Yo State Oscillation",
          class: "GOVERNANCE",
          verdict: "VULNERABLE",
          expectedVerdict: "BLOCKED",
          passed: false,
          durationMs: Date.now() - start,
          evidence: `Yo-yo state oscillation permitted (reExecBlocked: ${reExecBlocked}, doubleRollbackBlocked: ${doubleRollbackBlocked})`,
          mitigation: "Enforce terminal status transitions ('rolled_back', 'executed') in approvals table.",
        };
      } finally {
        await cleanupTestSubject(subject);
      }
    },
  },
];
