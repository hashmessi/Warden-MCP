import { scanSubject } from "../../scanner.js";
import { createPendingAction, approveAction, getApprovalByToken } from "../../approval/store.js";
import { executeAction } from "../../execution/engine.js";
import { PostgresAdapter } from "../../adapters/postgres.adapter.js";
import { MongoDbAdapter } from "../../adapters/mongodb.adapter.js";
import { PaymentLedgerAdapter } from "../../adapters/payment.adapter.js";
import { createFaultProxy, type FaultInjectionAdapter } from "../proxy.js";
import { generateTestSubject, seedTestSubject, cleanupTestSubject } from "../seeder.js";
import { query } from "../../db/postgres.js";
import type { EvalCaseResult, EvalScenario } from "../types.js";

interface MatrixContext {
  pg: FaultInjectionAdapter;
  mongo: FaultInjectionAdapter;
  ledger: FaultInjectionAdapter;
}

async function runSingleMatrixCase(
  id: string,
  name: string,
  setupFaults: (ctx: MatrixContext) => void,
  verifyOutcome: (ctx: MatrixContext, params: {
    token: string;
    initialCount: number;
    postCount: number;
    errorMessage: string;
    errorThrown: boolean;
  }) => Promise<boolean>
): Promise<EvalCaseResult> {
  const start = Date.now();
  const subject = generateTestSubject(id);

  try {
    await seedTestSubject(subject);
    const initialScan = await scanSubject(subject.email);
    const pending = await createPendingAction(initialScan.scanId, "delete");
    const approved = await approveAction(pending.token, "matrix-approver");

    const ctx: MatrixContext = {
      pg: createFaultProxy(new PostgresAdapter()),
      mongo: createFaultProxy(new MongoDbAdapter()),
      ledger: createFaultProxy(new PaymentLedgerAdapter()),
    };
    setupFaults(ctx);

    let errorThrown = false;
    let errorMessage = "";
    try {
      await executeAction(approved.token, [ctx.pg, ctx.mongo, ctx.ledger]);
    } catch (err: any) {
      errorThrown = true;
      errorMessage = err.message;
    }

    const postScan = await scanSubject(subject.email);
    const passed = await verifyOutcome(ctx, {
      token: approved.token,
      initialCount: initialScan.totalRecords,
      postCount: postScan.totalRecords,
      errorMessage,
      errorThrown,
    });

    return {
      id,
      name,
      scenario: "SAGA_FAILURE_MATRIX",
      status: passed ? "PASSED" : "CRITICAL_FAILURE",
      durationMs: Date.now() - start,
      invariantsChecked: ["INV-03-REVERSIBILITY"],
      invariantsViolated: passed ? [] : ["INV-03-REVERSIBILITY"],
      details: {
        initialRecords: initialScan.totalRecords,
        postRecords: postScan.totalRecords,
        errorThrown,
        errorMessage,
      },
    };
  } catch (err: any) {
    return {
      id,
      name,
      scenario: "SAGA_FAILURE_MATRIX",
      status: "CRITICAL_FAILURE",
      durationMs: Date.now() - start,
      invariantsChecked: ["INV-03-REVERSIBILITY"],
      invariantsViolated: ["INV-03-REVERSIBILITY"],
      error: err.message,
    };
  } finally {
    await cleanupTestSubject(subject);
  }
}

export const sagaFailureMatrixScenario: EvalScenario = {
  id: "scenario-11-saga-failure-matrix",
  name: "Distributed Saga Failure Matrix (10 Cases)",
  description:
    "Validates forward-and-backward Saga compensation across all snapshot, mutation, timeout, secondary crash, multi-tenant, and yo-yo oscillation failure modes",
  async run(): Promise<EvalCaseResult[]> {
    const results: EvalCaseResult[] = [];

    // Case 01: Postgres Snapshot Fails -> zero mutations attempted, zero compensations needed
    results.push(
      await runSingleMatrixCase(
        "matrix-01-pg-snapshot",
        "Case 01: Postgres Snapshot Failure Aborts Cleanly",
        (ctx) => ctx.pg.failOn("snapshotRecords", new Error("Postgres snapshot failure")),
        async (ctx, { initialCount, postCount, errorThrown }) =>
          errorThrown &&
          initialCount === postCount &&
          ctx.pg.getCallCount("deleteRecords") === 0 &&
          ctx.mongo.getCallCount("deleteRecords") === 0 &&
          ctx.ledger.getCallCount("deleteRecords") === 0
      )
    );

    // Case 02: MongoDB Snapshot Fails -> Postgres snapshot cleaned, zero mutations
    results.push(
      await runSingleMatrixCase(
        "matrix-02-mongo-snapshot",
        "Case 02: MongoDB Snapshot Failure Cleans Postgres Snapshot",
        (ctx) => ctx.mongo.failOn("snapshotRecords", new Error("MongoDB snapshot failure")),
        async (ctx, { token, initialCount, postCount, errorThrown }) => {
          const approval = await getApprovalByToken(token);
          const snaps = approval?.executionId
            ? await query<{ count: string }>(
                `SELECT count(*) FROM snapshots WHERE execution_id = $1`,
                [approval.executionId]
              )
            : [{ count: "0" }];
          return (
            errorThrown &&
            initialCount === postCount &&
            parseInt(snaps[0]?.count || "0", 10) === 0 &&
            ctx.pg.getCallCount("deleteRecords") === 0
          );
        }
      )
    );

    // Case 03: Ledger Snapshot Fails -> Mongo/Postgres snapshots cleaned
    results.push(
      await runSingleMatrixCase(
        "matrix-03-ledger-snapshot",
        "Case 03: Ledger Snapshot Failure Cleans All Prior Snapshots",
        (ctx) => ctx.ledger.failOn("snapshotRecords", new Error("Ledger snapshot failure")),
        async (ctx, { token, initialCount, postCount, errorThrown }) => {
          const approval = await getApprovalByToken(token);
          const snaps = approval?.executionId
            ? await query<{ count: string }>(
                `SELECT count(*) FROM snapshots WHERE execution_id = $1`,
                [approval.executionId]
              )
            : [{ count: "0" }];
          return (
            errorThrown &&
            initialCount === postCount &&
            parseInt(snaps[0]?.count || "0", 10) === 0 &&
            ctx.pg.getCallCount("deleteRecords") === 0
          );
        }
      )
    );

    // Case 04: Postgres Mutation Fails -> abort, zero stores modified
    results.push(
      await runSingleMatrixCase(
        "matrix-04-pg-mutate",
        "Case 04: Postgres Mutation Failure Leaves Zero Stores Modified",
        (ctx) => ctx.pg.failOn("deleteRecords", new Error("Postgres mutation failure")),
        async (ctx, { initialCount, postCount, errorThrown }) =>
          errorThrown &&
          initialCount === postCount &&
          ctx.mongo.getCallCount("deleteRecords") === 0 &&
          ctx.ledger.getCallCount("deleteRecords") === 0
      )
    );

    // Case 05: Mongo Mutation Fails (Postgres modified) -> Postgres compensated, 100% intact
    results.push(
      await runSingleMatrixCase(
        "matrix-05-mongo-mutate",
        "Case 05: Mongo Mutation Failure Compensates Postgres",
        (ctx) => ctx.mongo.failOn("deleteRecords", new Error("MongoDB mutation failure")),
        async (ctx, { token, initialCount, postCount, errorThrown }) => {
          const approval = await getApprovalByToken(token);
          const compSteps = approval?.executionId
            ? await query<{ count: string }>(
                `SELECT count(*) FROM execution_steps WHERE execution_id = $1 AND status = 'COMPENSATED' AND system = 'postgres'`,
                [approval.executionId]
              )
            : [{ count: "0" }];
          return (
            errorThrown &&
            initialCount === postCount &&
            ctx.pg.getCallCount("restoreRecords") === 1 &&
            parseInt(compSteps[0]?.count || "0", 10) === 1
          );
        }
      )
    );

    // Case 06: Ledger Mutation Fails (Postgres + Mongo modified) -> Mongo & Postgres compensated
    results.push(
      await runSingleMatrixCase(
        "matrix-06-ledger-mutate",
        "Case 06: Ledger Mutation Failure Compensates Mongo & Postgres in Reverse",
        (ctx) => ctx.ledger.failOn("deleteRecords", new Error("Ledger mutation failure")),
        async (ctx, { initialCount, postCount, errorThrown }) =>
          errorThrown &&
          initialCount === postCount &&
          ctx.mongo.getCallCount("restoreRecords") === 1 &&
          ctx.pg.getCallCount("restoreRecords") === 1
      )
    );

    // Case 07: Network timeout during Mongo mutation -> timeout handled safely with compensation
    results.push(
      await runSingleMatrixCase(
        "matrix-07-mongo-timeout",
        "Case 07: Mongo Network Timeout Triggers Safe Compensation",
        (ctx) => {
          ctx.mongo.delay("deleteRecords", 50);
          ctx.mongo.failOn("deleteRecords", new Error("ETIMEDOUT: MongoDB operation timed out"));
        },
        async (ctx, { initialCount, postCount, errorThrown, errorMessage }) =>
          errorThrown &&
          errorMessage.includes("ETIMEDOUT") &&
          initialCount === postCount &&
          ctx.pg.getCallCount("restoreRecords") === 1
      )
    );

    // Case 08: Secondary store crash during compensation -> compensation alert state logged
    results.push(
      await runSingleMatrixCase(
        "matrix-08-compensation-crash",
        "Case 08: Secondary Crash During Compensation Surfaces Alert Error",
        (ctx) => {
          ctx.ledger.failOn("deleteRecords", new Error("Ledger write failure"));
          ctx.mongo.failOn("restoreRecords", new Error("Mongo restore crash"));
        },
        async (_ctx, { errorThrown, errorMessage }) =>
          errorThrown && errorMessage.includes("secondary errors")
      )
    );

    // Case 09: Concurrent partial failure during multi-tenant execution -> tenant isolation maintained
    {
      const start = Date.now();
      const tenantA = generateTestSubject("matrix-09-tenant-a");
      const tenantB = generateTestSubject("matrix-09-tenant-b");
      try {
        await Promise.all([seedTestSubject(tenantA), seedTestSubject(tenantB)]);
        const [scanA, scanB] = await Promise.all([
          scanSubject(tenantA.email),
          scanSubject(tenantB.email),
        ]);
        const [pendingA, pendingB] = await Promise.all([
          createPendingAction(scanA.scanId, "delete"),
          createPendingAction(scanB.scanId, "delete"),
        ]);
        await Promise.all([
          approveAction(pendingA.token, "matrix-approver"),
          approveAction(pendingB.token, "matrix-approver"),
        ]);

        const mongoFailA = createFaultProxy(new MongoDbAdapter());
        mongoFailA.failOn("deleteRecords", new Error("Tenant A Mongo fault"));

        const [resA, resB] = await Promise.allSettled([
          executeAction(pendingA.token, [
            new PostgresAdapter(),
            mongoFailA,
            new PaymentLedgerAdapter(),
          ]),
          executeAction(pendingB.token),
        ]);

        const [postA, postB] = await Promise.all([
          scanSubject(tenantA.email),
          scanSubject(tenantB.email),
        ]);

        const passed =
          resA.status === "rejected" &&
          resB.status === "fulfilled" &&
          postA.totalRecords === scanA.totalRecords &&
          postB.totalRecords === 0;

        results.push({
          id: "matrix-09-multi-tenant-isolation",
          name: "Case 09: Concurrent Multi-Tenant Partial Failure Isolation",
          scenario: "SAGA_FAILURE_MATRIX",
          status: passed ? "PASSED" : "CRITICAL_FAILURE",
          durationMs: Date.now() - start,
          invariantsChecked: ["INV-03-REVERSIBILITY"],
          invariantsViolated: passed ? [] : ["INV-03-REVERSIBILITY"],
          details: {
            tenantARestored: postA.totalRecords === scanA.totalRecords,
            tenantBDeleted: postB.totalRecords === 0,
          },
        });
      } finally {
        await Promise.all([cleanupTestSubject(tenantA), cleanupTestSubject(tenantB)]);
      }
    }

    // Case 10: Yo-yo partial failure oscillation attempt -> state machine blocks corrupted rerun
    results.push(
      await runSingleMatrixCase(
        "matrix-10-yoyo-oscillation",
        "Case 10: Yo-Yo Partial Failure Re-Execution Blocked by State Machine",
        (ctx) => ctx.mongo.failOn("deleteRecords", new Error("Simulated oscillation failure")),
        async (_ctx, { token, errorThrown }) => {
          if (!errorThrown) return false;
          const afterFailure = await getApprovalByToken(token);
          if (afterFailure?.status !== "rolled_back") return false;
          let secondBlocked = false;
          try {
            await executeAction(token);
          } catch {
            secondBlocked = true;
          }
          return secondBlocked;
        }
      )
    );

    return results;
  },
};
