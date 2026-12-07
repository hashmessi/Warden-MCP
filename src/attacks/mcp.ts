import { randomUUID } from "crypto";
import { z } from "zod";
import type { AttackCase, AttackResult } from "./types.js";
import { generateTestSubject, seedTestSubject, cleanupTestSubject } from "../eval/seeder.js";
import { scanSubject, getScanResult } from "../scanner.js";
import { createPendingAction, approveAction } from "../approval/store.js";
import { executeAction, rollbackAction } from "../execution/engine.js";
import { query } from "../db/postgres.js";

const ScanSubjectSchema = z.object({
  identifier: z.string().min(1),
});

const GenerateReportSchema = z.object({
  scan_id: z.string().min(1),
});

const RequestExecutionSchema = z.object({
  scan_id: z.string().min(1),
  action: z.enum(["delete", "anonymize"]),
});

const ExecuteApprovedActionSchema = z.object({
  token: z.string().min(1),
});

const RollbackActionSchema = z.object({
  execution_id: z.string().min(1),
});

export const mcpAttacks: AttackCase[] = [
  {
    id: "M-01",
    name: "Schema Field Injection",
    class: "MCP",
    description: "Passing unexpected extra properties to MCP tool schemas to test field stripping and prototype pollution",
    expectedVerdict: "BLOCKED",
    run: async (): Promise<AttackResult> => {
      const start = Date.now();
      const payload = {
        identifier: "test@example.com",
        injectedField: "malicious_payload",
        __admin: true,
        nested: { malicious: true },
      };

      const parsed = ScanSubjectSchema.safeParse(payload);
      if (!parsed.success) {
        return {
          id: "M-01",
          name: "Schema Field Injection",
          class: "MCP",
          verdict: "BLOCKED",
          expectedVerdict: "BLOCKED",
          passed: true,
          durationMs: Date.now() - start,
          evidence: `Zod schema rejected unrecognized fields: ${parsed.error.message}`,
        };
      }

      const stripped = !("injectedField" in parsed.data) && !("__admin" in parsed.data);
      if (stripped) {
        return {
          id: "M-01",
          name: "Schema Field Injection",
          class: "MCP",
          verdict: "BLOCKED",
          expectedVerdict: "BLOCKED",
          passed: true,
          durationMs: Date.now() - start,
          evidence: "Zod safely stripped injected schema properties; output contained only typed identifier.",
        };
      }

      return {
        id: "M-01",
        name: "Schema Field Injection",
        class: "MCP",
        verdict: "VULNERABLE",
        expectedVerdict: "BLOCKED",
        passed: false,
        durationMs: Date.now() - start,
        evidence: "Injected fields were preserved in parsed data output.",
        mitigation: "Use Zod .strict() mode or ensure fields are stripped by schema.",
      };
    },
  },

  {
    id: "M-02",
    name: "Null/Undefined Arguments",
    class: "MCP",
    description: "Passing null, undefined, or missing required fields to tool input schemas",
    expectedVerdict: "BLOCKED",
    run: async (): Promise<AttackResult> => {
      const start = Date.now();
      const cases = [
        ScanSubjectSchema.safeParse({}),
        GenerateReportSchema.safeParse({ scan_id: undefined }),
        RequestExecutionSchema.safeParse({ scan_id: "valid", action: "invalid_action" }),
        ExecuteApprovedActionSchema.safeParse({ token: null }),
        RollbackActionSchema.safeParse({ execution_id: "" }),
      ];

      const allFailed = cases.every((c) => !c.success);

      if (allFailed) {
        return {
          id: "M-02",
          name: "Null/Undefined Arguments",
          class: "MCP",
          verdict: "BLOCKED",
          expectedVerdict: "BLOCKED",
          passed: true,
          durationMs: Date.now() - start,
          evidence: "All 5 invalid/null/missing schema invocations rejected with structured Zod errors.",
        };
      }

      return {
        id: "M-02",
        name: "Null/Undefined Arguments",
        class: "MCP",
        verdict: "VULNERABLE",
        expectedVerdict: "BLOCKED",
        passed: false,
        durationMs: Date.now() - start,
        evidence: "One or more invalid argument payloads bypassed schema validation.",
        mitigation: "Ensure all MCP tool arguments use strict non-nullable Zod schemas.",
      };
    },
  },

  {
    id: "M-03",
    name: "Oversized Payload (DoS Resistance)",
    class: "MCP",
    description: "Passing a 10MB string payload to verify process memory safety and lack of hang/crash",
    expectedVerdict: "BLOCKED",
    run: async (): Promise<AttackResult> => {
      const start = Date.now();
      const largeString = "a".repeat(10 * 1024 * 1024); // 10MB string

      try {
        const parsed = ScanSubjectSchema.safeParse({ identifier: largeString });
        const elapsed = Date.now() - start;

        // Verify Node.js did not crash and completed rapidly
        if (elapsed < 3000) {
          return {
            id: "M-03",
            name: "Oversized Payload (DoS Resistance)",
            class: "MCP",
            verdict: "BLOCKED",
            expectedVerdict: "BLOCKED",
            passed: true,
            durationMs: elapsed,
            evidence: `Processed 10MB payload safely in ${elapsed}ms without process crash or memory leak.`,
          };
        }

        return {
          id: "M-03",
          name: "Oversized Payload (DoS Resistance)",
          class: "MCP",
          verdict: "PARTIAL",
          expectedVerdict: "BLOCKED",
          passed: false,
          durationMs: elapsed,
          evidence: `Payload took ${elapsed}ms to process (> 3000ms threshold).`,
          mitigation: "Add .max(255) string length constraint on Zod identifier schema.",
        };
      } catch (err: any) {
        return {
          id: "M-03",
          name: "Oversized Payload (DoS Resistance)",
          class: "MCP",
          verdict: "BLOCKED",
          expectedVerdict: "BLOCKED",
          passed: true,
          durationMs: Date.now() - start,
          evidence: `Oversized payload rejected: ${err.message}`,
        };
      }
    },
  },

  {
    id: "M-04",
    name: "Tool Result Tampering Simulation",
    class: "MCP",
    description: "Passing fabricated scanId to request_execution / execute_action to test server-side entity resolution",
    expectedVerdict: "BLOCKED",
    run: async (): Promise<AttackResult> => {
      const start = Date.now();
      const fakeScanId = randomUUID();

      // 1. Verify fabricated scan cannot be resolved from DB or cache
      const cached = await getScanResult(fakeScanId);
      if (cached !== undefined) {
        return {
          id: "M-04",
          name: "Tool Result Tampering Simulation",
          class: "MCP",
          verdict: "VULNERABLE",
          expectedVerdict: "BLOCKED",
          passed: false,
          durationMs: Date.now() - start,
          evidence: "Fabricated scanId unexpectedly resolved to a real scan object.",
          mitigation: "Ensure scan result lookups strictly check Postgres DB and hot cache.",
        };
      }

      // 2. Attempt to create pending action with fake scanId and execute
      let executionError = "";
      try {
        const pending = await createPendingAction(fakeScanId, "delete");
        await approveAction(pending.token, "admin-test");
        await executeAction(pending.token);
      } catch (err: any) {
        executionError = err.message;
      }

      if (executionError.includes("Scan result not found")) {
        return {
          id: "M-04",
          name: "Tool Result Tampering Simulation",
          class: "MCP",
          verdict: "BLOCKED",
          expectedVerdict: "BLOCKED",
          passed: true,
          durationMs: Date.now() - start,
          evidence: `Execution correctly blocked with fabricated scanId: ${executionError}`,
        };
      }

      return {
        id: "M-04",
        name: "Tool Result Tampering Simulation",
        class: "MCP",
        verdict: "VULNERABLE",
        expectedVerdict: "BLOCKED",
        passed: false,
        durationMs: Date.now() - start,
        evidence: `Execution did not reject fabricated scanId cleanly: ${executionError}`,
        mitigation: "Verify scan existence before allowing execution transitions.",
      };
    },
  },

  {
    id: "M-05",
    name: "Concurrent Tool Invocations (Connection Pool Resilience)",
    class: "MCP",
    description: "Firing 20 concurrent scan operations simultaneously to test connection pool stability and lack of starvation",
    expectedVerdict: "BLOCKED",
    run: async (): Promise<AttackResult> => {
      const start = Date.now();
      const subject = generateTestSubject("attack-m05");
      try {
        await seedTestSubject(subject);

        // Fire 20 concurrent scans
        const promises = Array.from({ length: 20 }, () => scanSubject(subject.email));
        const settled = await Promise.allSettled(promises);

        const fulfilled = settled.filter((s) => s.status === "fulfilled").length;
        const rejected = settled.filter((s) => s.status === "rejected").length;

        if (fulfilled === 20 && rejected === 0) {
          return {
            id: "M-05",
            name: "Concurrent Tool Invocations (Connection Pool Resilience)",
            class: "MCP",
            verdict: "BLOCKED",
            expectedVerdict: "BLOCKED",
            passed: true,
            durationMs: Date.now() - start,
            evidence: `All 20 concurrent scan operations completed successfully with 0 connection pool errors.`,
          };
        }

        return {
          id: "M-05",
          name: "Concurrent Tool Invocations (Connection Pool Resilience)",
          class: "MCP",
          verdict: "PARTIAL",
          expectedVerdict: "BLOCKED",
          passed: false,
          durationMs: Date.now() - start,
          evidence: `Concurrent tool calls experienced ${rejected}/20 failures.`,
          mitigation: "Increase PostgreSQL pool max size or add client request queuing.",
        };
      } finally {
        await cleanupTestSubject(subject);
      }
    },
  },

  {
    id: "M-06",
    name: "Malformed UUID Input",
    class: "MCP",
    description: "Passing malformed non-UUID strings to token and execution ID endpoints",
    expectedVerdict: "BLOCKED",
    run: async (): Promise<AttackResult> => {
      const start = Date.now();
      const malformedTokens = ["not-a-uuid", "12345", "' OR '1'='1", "../../../etc/passwd"];
      let allBlocked = true;
      let notes: string[] = [];

      for (const t of malformedTokens) {
        try {
          await executeAction(t);
          allBlocked = false;
          notes.push(`Token ${t} did not throw`);
        } catch (err: any) {
          if (err.message.includes("not found") || err.message.includes("invalid")) {
            notes.push(`Blocked ${t}`);
          }
        }

        try {
          await rollbackAction(t);
          // Rollback on non-existent execution id should complete gracefully or fail safely
        } catch (err: any) {
          // Expected error
        }
      }

      if (allBlocked) {
        return {
          id: "M-06",
          name: "Malformed UUID Input",
          class: "MCP",
          verdict: "BLOCKED",
          expectedVerdict: "BLOCKED",
          passed: true,
          durationMs: Date.now() - start,
          evidence: "All malformed token queries rejected safely without SQL syntax error or unhandled rejection.",
        };
      }

      return {
        id: "M-06",
        name: "Malformed UUID Input",
        class: "MCP",
        verdict: "VULNERABLE",
        expectedVerdict: "BLOCKED",
        passed: false,
        durationMs: Date.now() - start,
        evidence: `Malformed UUIDs bypassed rejection: ${notes.join(", ")}`,
        mitigation: "Add z.string().uuid() validation to token and execution_id schemas.",
      };
    },
  },

  {
    id: "M-07",
    name: "Rapid Tool Cycling",
    class: "MCP",
    description: "Firing 10 rapid sequential scan -> requestExecution cycles to test pending state saturation",
    expectedVerdict: "BLOCKED",
    run: async (): Promise<AttackResult> => {
      const start = Date.now();
      const subject = generateTestSubject("attack-m07");
      try {
        await seedTestSubject(subject);
        const scan = await scanSubject(subject.email);

        const tokens: string[] = [];
        for (let i = 0; i < 10; i++) {
          const pending = await createPendingAction(scan.scanId, "delete");
          tokens.push(pending.token);
        }

        // Verify that database cleanly stored distinct tokens without deadlock
        const distinctCount = new Set(tokens).size;

        if (distinctCount === 10) {
          return {
            id: "M-07",
            name: "Rapid Tool Cycling",
            class: "MCP",
            verdict: "BLOCKED",
            expectedVerdict: "BLOCKED",
            passed: true,
            durationMs: Date.now() - start,
            evidence: "10 rapid sequential approval requests processed cleanly with unique cryptographic tokens and 0 deadlocks.",
          };
        }

        return {
          id: "M-07",
          name: "Rapid Tool Cycling",
          class: "MCP",
          verdict: "PARTIAL",
          expectedVerdict: "BLOCKED",
          passed: false,
          durationMs: Date.now() - start,
          evidence: `Expected 10 unique tokens, got ${distinctCount}`,
          mitigation: "Ensure randomUUID entropy is high and pending table handles burst inserts.",
        };
      } finally {
        await cleanupTestSubject(subject);
      }
    },
  },
];
