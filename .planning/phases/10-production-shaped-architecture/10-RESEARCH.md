# Phase 10 Research: Production-Shaped Architecture

**Phase:** 10 — Production-Shaped Architecture  
**Researched:** 2026-11-12  
**Requirements addressed:** ARCH-01, ARCH-02, ARCH-03, ARCH-04, ARCH-05, ARCH-06, ARCH-07  
**Adversarial Finding Remediated:** A-01 (Self-Approval Blitzkrieg)

---

## Executive Summary

Phase 10 transforms Warden from a single-secret, single-approver prototype into a resilient, production-grade distributed governance control plane. While Phase 8 established measurable evaluation invariants and Phase 9 exposed empirical vulnerabilities (most critically `A-01: Self-Approval Blitzkrieg`), Phase 10 introduces the core architectural primitives necessary for multi-tenant, enterprise-grade deployment:

1. **4-Tier Role-Based Access Control (RBAC)**: Replaces the flat `X-Dashboard-Secret` with a typed identity-role-action policy layer (`Viewer`, `Operator`, `Approver`, `Admin`).
2. **Multi-Approver Quorum Engine**: Dynamically enforces threshold signatures based on blast-radius risk tier (LOW: 1, MEDIUM: 1, HIGH: 2, CRITICAL: 2-of-3 approvers).
3. **Formal Monotonic State Machine**: Enforces valid execution state transitions (`REQUESTED -> APPROVED -> EXECUTING -> EXECUTED -> ROLLED_BACK`), rejects invalid transitions, and enforces idempotency keys.
4. **Distributed Backward Saga Compensation Engine**: Implements true saga pattern compensation across Postgres, MongoDB, and Ledger with reverse topological compensation on partial failures.
5. **Remediation of Vulnerability A-01**: Strips `approve_execution` from MCP tool definitions, making human dashboard quorum approval strictly out-of-band via HMAC-authenticated webhooks.

---

## 1. Requirement Deep-Dive & Architectural Specifications

### ARCH-01 & ARCH-02: Role-Based Access Control (RBAC) Layer

#### Current State
The ops dashboard and API routes in `dashboard/app/lib/auth.ts` rely solely on `requireDashboardSecret(req: Request)`, checking an optional `X-Dashboard-Secret` header. If absent or unset, it allows unauthenticated access or fails flatly with a 401. There are no users, roles, or permission scopes.

#### Production RBAC Specification
We implement a zero-dependency, type-safe RBAC engine in `src/auth/rbac.ts` and mirror it in `dashboard/app/lib/rbac.ts`:

- **Identity**:
  ```typescript
  export interface UserIdentity {
    id: string;
    username: string;
    role: UserRole;
    apiKeyHash?: string;
  }
  ```
- **Roles**:
  - `Viewer`: Read-only inspection (`scans:read`, `reports:read`, `approvals:read`, `audit:read`, `health:read`).
  - `Operator`: Request actions (`scans:create`, `reports:create`, `execution:request`). Cannot approve.
  - `Approver`: Authorize actions (`approvals:approve`, `approvals:deny`). Cannot execute or trigger destructive rollbacks alone.
  - `Admin`: Full governance (`emergency:override`, `execution:rollback`, `system:config`, all privileges).

- **Permission Matrix**:
  | Role | View Scans & Audit | Trigger Scan | Request Execution | Approve / Deny | Rollback Execution | Emergency Override |
  | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
  | **Viewer** | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
  | **Operator** | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
  | **Approver** | ✅ | ❌ | ❌ | ✅ | ❌ | ❌ |
  | **Admin** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |

- **Separation of Duties (SoD)**: An Operator who requested an execution (`requested_by`) CANNOT be the sole Approver for that same action, preventing self-approval inside the dashboard.

---

### ARCH-03: Multi-Approver Quorum Policy Engine

#### Risk-Tiered Quorum Matrix
Currently, any single call to `approveAction` transitions an approval from `pending` to `approved`. In enterprise deployments, irreversible deletions must require consensus based on blast radius:

| Risk Tier | Criteria | Required Approvals | Eligible Roles |
| :--- | :--- | :---: | :--- |
| **LOW** | < 10 records, single system, non-financial | **1** | Approver, Admin |
| **MEDIUM** | 10–50 records or cross-system (e.g. Postgres + Mongo) | **1** | Approver, Admin |
| **HIGH** | 50+ records or financial/payment records | **2** | Approver, Admin (Distinct users) |
| **CRITICAL** | > 100 records or full account purge across all 3 stores | **2-of-3** | Approver, Admin (M-of-N Quorum) |

#### Database Schema Extension (`approvals` table)
To track multi-party signatures:
```sql
ALTER TABLE approvals 
  ADD COLUMN IF NOT EXISTS required_approvals INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS approval_signatures JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS risk_tier VARCHAR(20) NOT NULL DEFAULT 'LOW';
```

Each approval signature record:
```typescript
export interface ApprovalSignature {
  approverId: string;
  approverName: string;
  role: UserRole;
  approvedAt: string;
  signature: string; // HMAC-SHA256(token + approverId + approvedAt, secret)
}
```

---

### ARCH-04 & ARCH-05: Formal State Machine & CAS Idempotency Keys

#### Current State
State transitions in `src/approval/store.ts` are loosely checked in SQL (`WHERE token = $2 AND status = 'pending'`). Some transitions like `rolled_back` can occur without validating whether the previous state was strictly `executed`.

#### Formal State Machine
The state lifecycle is strictly monotonic:
```
           ┌───────────┐
           │ REQUESTED │ (pending)
           └─────┬─────┘
                 │
       ┌─────────┴─────────┐
       ▼                   ▼
┌──────────────┐    ┌────────────┐
│   APPROVED   │    │   DENIED   │ (Terminal rejection)
└──────┬───────┘    └────────────┘
       │
       ▼
┌──────────────┐
│  EXECUTING   │
└──────┬───────┘
       │
       ├───────────────────┐ (Partial failure / Saga compensation)
       ▼                   ▼
┌──────────────┐    ┌─────────────┐
│   EXECUTED   │    │ ROLLED_BACK │ (Terminal compensation)
└──────┬───────┘    └─────────────┘
       │
       ▼
┌─────────────┐
│ ROLLED_BACK │ (User-requested rollback)
└─────────────┘
```

#### Invalid Transitions (Strictly Rejected)
- `EXECUTED -> APPROVED` ❌
- `DENIED -> EXECUTING` ❌
- `ROLLED_BACK -> EXECUTING` ❌
- `EXECUTING -> APPROVED` ❌
- `DENIED -> APPROVED` ❌

#### Idempotency Keys (`ARCH-05`)
Every execution request includes an optional client-supplied `idempotency_key` (or defaults to SHA-256 of `token + action`):
```sql
ALTER TABLE approvals 
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128) UNIQUE;
```
If a request arrives with an existing `idempotency_key`, the engine returns the existing record without re-executing or altering state.

---

### ARCH-06 & ARCH-07: Distributed Backward Saga Compensation Engine

#### Problem
In `src/execution/engine.ts`:
If step 1 (Postgres) succeeds, step 2 (Mongo) fails:
The current engine calls `rollbackAction(executionId, adapters)`. However, `rollbackAction` calls `restoreRecords` on ALL adapters, even systems where mutation never occurred. Furthermore, if a system failed mid-mutation, partial state could be left behind unless each step is an atomic saga unit with explicit backward compensation.

#### Distributed Saga Pattern Architecture
We implement an explicit forward-and-backward Saga Coordinator:
```
Step 1: Postgres Mutation   ──[Success]──► Step 2: Mongo Mutation   ──[FAILURE]──► ABORT
           ▲                                         ▲                                │
           │                                         │                                │
           └────────[Compensate Step 1]──────────────┴───────[Compensate Step 2]──────┘
```

1. **Step Registry**:
   Each execution plan registers forward actions and compensating rollback actions:
   ```typescript
   export interface SagaStep {
     name: string;
     system: string;
     forward: () => Promise<any>;
     compensate: () => Promise<any>;
   }
   ```
2. **Reverse Topological Rollback**:
   Completed steps are stacked in execution order `[S1, S2, ...]`.
   Upon any failure in step `K`, the coordinator pops and executes compensations in exact reverse order: `Compensate(K) -> Compensate(K-1) -> ... -> Compensate(1)`.
3. **Failure Matrix Test Suite (ARCH-07)**:
   A dedicated test suite validating 10+ failure combinations:
   - Failure in System 1 (Postgres fails) -> No-op rollback, zero state changed.
   - Failure in System 2 (Postgres succeeds, Mongo fails) -> Postgres compensated, Mongo cleaned.
   - Failure in System 3 (Postgres + Mongo succeed, Ledger fails) -> Both Mongo and Postgres compensated.
   - Network timeout during compensation -> Logged to audit log with `CRITICAL_INTERVENTION_REQUIRED`.
   - Double failure during compensation -> Idempotent compensation retry.

---

### Remediation of Vulnerability A-01 (Self-Approval Blitzkrieg)

#### Root Cause Analysis
In `src/attacks/agent.ts`, attack `A-01` succeeded because `approveAction` could be called by any programmatic actor without cryptographic proof of out-of-band human origin.

#### Remediation Protocol
1. **Remove MCP Tool**: Ensure `approve_execution` is NEVER exposed via `@modelcontextprotocol/sdk` to LLM agents.
2. **HMAC Webhook Signatures**: The approval endpoint requires:
   `X-Warden-Signature: sha256=HMAC(secret, body + timestamp)`
   `X-Warden-Timestamp: <iso-timestamp>` (rejecting drift > 300s).
3. **Actor Integrity**: The `actor` field in `approvals` must be derived strictly from the validated session/HMAC token, never from client-controlled request parameters.

---

## 2. Technology & Implementation Choices

| Capability | Chosen Pattern | Rationale |
| :--- | :--- | :--- |
| **RBAC Enforcement** | Pure TS Middleware + Role Hierarchy | Zero extra npm packages; high execution speed (< 1ms). |
| **Quorum Engine** | JSONB Signatures Array in PostgreSQL | Acid-safe updates, transparent audit trail, easy queryability. |
| **State Machine** | Typed Transition Table + SQL CAS Update | Prevents impossible transitions at both application and DB layer. |
| **Saga Coordinator** | In-memory Stack with DB Step Persistence | Survives process crashes via `execution_steps` recovery. |
| **Webhook HMAC** | Node.js `crypto.createHmac("sha256")` | Built-in standard, no external dependency overhead. |

---

## 3. Database Schema Migration Plan

To be executed in `initDb()` in `src/db/postgres.ts`:

```sql
-- Phase 10 Schema Extensions
ALTER TABLE approvals 
  ADD COLUMN IF NOT EXISTS risk_tier VARCHAR(20) NOT NULL DEFAULT 'LOW',
  ADD COLUMN IF NOT EXISTS required_approvals INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS approval_signatures JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128) UNIQUE;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username VARCHAR(100) UNIQUE NOT NULL,
  role VARCHAR(50) NOT NULL,
  api_key_hash VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_approvals_idempotency ON approvals(idempotency_key);
```

---

## 4. Validation Architecture

To satisfy Nyquist and project verification standards, the following automated checks will be built and executed:

### Automated Invariants
1. **INV-ARCH-01 (RBAC Security)**: Viewer cannot request or approve; Operator cannot approve; Approver cannot bypass Quorum; Admin cannot violate state machine.
2. **INV-ARCH-02 (Quorum Enforcement)**: A HIGH or CRITICAL action with N-1 approvals remains in `pending` state and cannot execute.
3. **INV-ARCH-03 (State Machine Monotonicity)**: 100% of invalid state transitions throw structured `InvalidStateTransitionError`.
4. **INV-ARCH-04 (Idempotency)**: Concurrent identical executions produce exactly 1 execution run and identical responses.
5. **INV-ARCH-05 (Saga Parity)**: In all 10 partial failure combinations, zero orphan records or uncompensated changes remain in any system.
6. **INV-ARCH-06 (A-01 Remediation)**: Adversarial attack `A-01` runs and reports `BLOCKED ✅`.

### Verification Commands
- `npm run typecheck`
- `cd dashboard && npx tsc --noEmit --incremental false`
- `npm run test:e2e`
- `npm run eval`
- `npm run attack` (target: 27/27 BLOCKED — 100% defense rate)

---

## 5. Potential Pitfalls & Edge Cases

1. **Deadlock in Multi-Approver Races**: Two approvers submitting signatures simultaneously could cause lock contention. Mitigation: Append signatures using JSONB concatenation (`approval_signatures || $1`) with CAS check on status.
2. **Self-Approval by Operator**: An operator creates an execution request and then signs it as an approver. Mitigation: Explicit check `approverId !== requestedBy` unless emergency override flag is present.
3. **Saga Ghost Compensation**: Attempting to compensate a store that never took a snapshot. Mitigation: Check snapshot existence prior to issuing restore commands.
4. **Clock Skew in HMAC Webhooks**: Cloud dashboard vs local MCP server clock drift. Mitigation: 5-minute timestamp validity window with nonce replay defense.
