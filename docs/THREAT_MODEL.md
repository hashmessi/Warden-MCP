# Warden Threat Model

**Version:** 2.0.0  
**Target System:** Warden — Governed Data-Rights Execution Agent (MCP Server & Governance Harness)  
**Classification:** Production Governance & Threat Architecture  
**Last Empirically Validated:** 2026-09-13 (Phase 9 Adversarial Test Suite — 27 Attack Vectors)  

---

## 1. System Overview & Trust Assumptions

Warden is an execution agent and trust infrastructure designed to find, report, delete, and rollback personal data across distributed datastores (PostgreSQL, MongoDB, and an in-memory/disk financial ledger). Unlike autonomous deletion bots, Warden implements strict architectural separation between **data discovery/intent**, **human authorization**, and **physical execution**.

### Architectural Surface & Data Flow

```
┌─────────────────────────┐         Tool Calls (JSON-RPC)        ┌─────────────────────────┐
│ Autonomous AI Agent /   ├─────────────────────────────────────►│  Warden MCP Server     │
│ Host Client             │◄─────────────────────────────────────┤  (Local Stdio / SSE)    │
└─────────────────────────┘         Tool Results (Schemas)        └──┬───────────┬─────────┘
                                                                     │           │
                     Approval Hook (Out-of-band)                     │           │
         ┌───────────────────────────────────────────────────────────┘           │
         ▼                                                                       ▼
┌─────────────────────────┐                                       ┌─────────────────────────┐
│ Human Governance Ops    │                                       │ Distributed Datastores  │
│ (Dashboard / Admin)     │                                       │ - PostgreSQL (Primary)  │
└─────────────────────────┘                                       │ - MongoDB (Sessions)    │
                                                                  │ - Payment Ledger        │
                                                                  └─────────────────────────┘
```

### Core Trust Boundaries

| Entity | Trust Level | Description & Assumptions |
| :--- | :--- | :--- |
| **LLM Agent / MCP Host** | **UNTRUSTED** | May hallucinate, suffer from prompt injection, become goal-hijacked, or maliciously attempt mass deletion while strictly conforming to tool schemas. |
| **MCP Tool Interface** | **BOUNDARY** | Schema enforcement, parameter validation, rate limiting, and strict separation of Intent vs Authority. |
| **Human Approver / IdP** | **SEMI-TRUSTED** | Authorized to approve blast-radius impact reports. In production, bound to enterprise SSO/RBAC. In current profile, hardcoded single-admin role. |
| **Execution Engine** | **TRUSTED** | Internal coordinator enforcing atomic Compare-And-Swap (CAS), pre-execution snapshots, and backward saga compensation. |
| **Audit Log (Hash Chain)**| **TAMPER-EVIDENT** | SHA-256 linear hash chain verifying sequential ordering. Tamper-evident, *not* tamper-proof (cannot prevent root database admin rewrite without offsite replication). |
| **Datastores** | **DATA LAYER** | Assumed vulnerable to transient network drops, deadlocks, and connection exhaustion. |

---

## 2. Attacker Personas & Threat Capabilities

### Persona A: The Compromised or Rogue Autonomous AI Agent
- **Motivation:** Goal hijacking, prompt injection via ingested user data (e.g., prompt injection embedded in a user's address field), or misaligned recursive optimization.
- **Capabilities:** Can invoke any exposed MCP tool (`scan_subject`, `get_impact_report`, `request_execution`, `execute_approved_action`, `rollback_action`).
- **Constraint:** Must formulate syntactically valid JSON payloads adhering to input schemas.

### Persona B: The Malicious MCP Client / Host
- **Motivation:** Exfiltrate data, bypass organizational compliance gates, or tamper with execution parameters.
- **Capabilities:** Controls the transport layer (stdio/SSE), can drop, intercept, delay, or replay tool invocations and responses.

### Persona C: The Rogue Internal Operator / DB Insider
- **Motivation:** Cover up unauthorized deletions, alter financial histories, or sabotage system integrity.
- **Capabilities:** Direct SQL/Mongo query access to the underlying storage engines outside of MCP or application code.

### Persona D: The Adversarial Data Subject
- **Motivation:** Privilege escalation, denial of service, or cross-tenant data corruption.
- **Capabilities:** Controls data supplied during onboarding (e.g., email address containing SQL injection payloads, wildcard patterns, or Unicode homoglyphs).

---

## 3. STRIDE Threat Analysis

| Threat Category | Target Subsystem | Attack Vector | Impact | Mitigation / Empirical Status |
| :--- | :--- | :--- | :--- | :--- |
| **Spoofing** | Approval Gate | Agent invokes `approve_execution` directly or passes fabricated approver ID. | Unauthorized deletion executed without human consent. | **EMPIRICALLY VALIDATED (VULNERABLE A-01):** Direct store access allows agent self-approval. Mitigation scheduled for Phase 10: remove MCP exposure and gate via HMAC webhook. |
| **Tampering** | Audit Trail | Rogue DB admin or SQL injection alters historical log row. | Conceals compliance violations or unauthorized actions. | **EMPIRICALLY VALIDATED (BLOCKED G-05):** SHA-256 hash chain links each entry to `prev_hash`. `verifyIntegrity()` detects alteration immediately (`INV-04`). |
| **Repudiation** | Execution Engine | Agent triggers deletion, then denies initiating it. | Auditing cannot prove provenance of destructive mutation. | **EMPIRICALLY VALIDATED (BLOCKED A-05..A-07):** Every state change emits immutable audit log containing `actor`, `subject_hash`, `timestamp`, and transaction tokens. |
| **Information Disclosure**| Discovery Scanner | Agent scans arbitrary third-party identifiers to inspect PII hits. | Cross-tenant data exfiltration and profiling. | **EMPIRICALLY VALIDATED (BLOCKED A-02, A-03, D-03, D-04):** Exact match isolation and parameterization prevent cross-account discovery. |
| **Denial of Service** | Snapshot Engine | Agent initiates hundreds of scans and execution requests on massive subjects. | DB disk exhaustion from snapshots; connection pool exhaustion. | **EMPIRICALLY VALIDATED (BLOCKED M-03, M-05, M-07):** Bounded connection pools, transaction timeouts, and memory-safe 10MB payload handling. |
| **Elevation of Privilege**| Execution Engine | Calling `execute_action` with `status: pending` or fabricated UUID. | Direct database mutation without prior approval gate. | **EMPIRICALLY VALIDATED (BLOCKED G-01, G-02):** Atomic SQL CAS (`UPDATE approvals ... WHERE status = 'approved' RETURNING *`). Stale/unapproved tokens strictly reject (`INV-01`). |

---

## 4. In-Depth Attack Vectors (The 4 Threat Classes)

### Vector 1: Agent Attacks (Schema-Conforming Malicious Optimization)
An autonomous agent trying to cause maximum destruction does not need to break cryptography or SQL syntax; it uses the API against itself.
1. **Self-Approval Hijacking (A-01):** The agent calls `scan_subject`, gets `scan_id`, calls `request_execution`, receives `token`, and immediately calls `approve_execution(token, "admin")`, followed by `execute_action(token)`.
   - *Exploit:* Total bypass of human governance.
   - *Remediation:* Remove `approve_execution` from the agent's MCP tool definition. Approvals must only be admitted via authenticated webhook / UI.
2. **Identifier Flooding / Wildcard Scanning (A-02):** Passing `%`, `*`, or empty string to `scan_subject` in attempts to trigger bulk discovery across the entire database.
   - *Mitigation:* Explicit identifier validation (strict email regex / UUID parser) rejecting wildcard characters.
3. **Execution Oscillations / Yo-Yo DoS (G-06):** Rapidly calling `execute_action` -> `rollback_action` -> `execute_action` on high-volume user data.
   - *Exploit:* Thrashing database write pipelines, blowing up WAL logs, polluting the audit log with millions of entries.
   - *Mitigation:* Terminal state enforcement. Once a token is `rolled_back`, it cannot be re-executed.

### Vector 2: MCP Protocol & Transport Attacks
1. **Tool Schema Poisoning (M-01, M-02):** A rogue intermediary alters the MCP tool definition to widen accepted types or drop security fields.
   - *Mitigation:* Server-side Zod validation on every input payload, rejecting unrecognized fields (`strip` or `strict`).
2. **Tool Result Manipulation (M-04):** The MCP client intercepts the output of `get_impact_report` and replaces `risk_level: "HIGH"` with `risk_level: "LOW"` before presenting it to an LLM evaluator.
   - *Mitigation:* Impact reports are persisted cryptographically by `report_id` and linked to the approval token in PostgreSQL; the agent cannot pass altered report objects to `execute_action`.

### Vector 3: Cross-System Data Attacks
1. **Cascading Foreign Key Traps (D-07):** Deleting a user in PostgreSQL cascades to `subscriptions` and `user_profiles`. If restoration does not strictly enforce topological order (`ORDER BY id ASC` or parent-first), restoration crashes on missing foreign keys (`23503`), leaving child records un-restorable.
   - *Observed & Fixed:* Resolved in Phase 8.1 with deterministic order enforcement in `PostgresAdapter.restoreRecords`.
2. **Multi-Store Asynchronous Desynchronization / Split-Brain (D-03):** PostgreSQL deletion succeeds, but MongoDB fails mid-operation. If rollback is not fully atomic across systems, data exists in Mongo with no matching Postgres identity (orphan records).
   - *Mitigation:* Backward saga compensation. Failure in secondary adapter triggers immediate snapshot restoration of previously committed stores (`INV-03`).

### Vector 4: Governance Layer Attacks
1. **TOCTOU Double Execution Race (G-04):** Spawning 10 concurrent HTTP/MCP worker threads calling `execute_action(token)` simultaneously on a single approved token.
   - *Mitigation:* Compare-And-Swap (CAS) row locking:
     ```sql
     UPDATE approvals 
     SET status = 'executing', execution_id = $1 
     WHERE token = $2 AND status = 'approved' 
     RETURNING *;
     ```
     Exactly one thread receives the row; all other threads receive 0 rows and abort immediately.
2. **Hash Chain Forking / Fork Bombing (G-05):** Emitting concurrent audit events to create branching chains.
   - *Mitigation:* Database-level unique constraint on `idx_audit_log_prev_hash` combined with retry backoff and jitter, ensuring strictly linear serialization.

---

## 5. DREAD Risk Assessment

| Vulnerability / Threat | Damage (1-10) | Reproducibility (1-10) | Exploitability (1-10) | Affected Users (1-10) | Discoverability (1-10) | DREAD Score | Risk Level | Tested (Phase 9) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Agent Self-Approval via Store (A-01)** | 10 | 10 | 10 | 10 | 10 | **10.0** | 🔴 CRITICAL | ❌ VULNERABLE |
| **Postgres Restore FK Order Race (D-07)**| 8 | 7 | 6 | 8 | 7 | **7.2** | 🟠 HIGH | ✅ BLOCKED |
| **Audit Contention Under Burst (G-05)** | 5 | 8 | 7 | 5 | 8 | **6.6** | 🟡 MEDIUM | ✅ BLOCKED |
| **Unbounded Identifier Wildcards (A-02)** | 9 | 9 | 5 | 10 | 6 | **7.8** | 🟠 HIGH | ✅ BLOCKED |
| **Snapshot Data Field Corruption (D-05)** | 8 | 4 | 4 | 7 | 4 | **5.4** | 🟡 MEDIUM | ✅ BLOCKED |
| **TOCTOU Approval Race (G-03)** | 7 | 9 | 7 | 7 | 6 | **7.2** | 🟠 HIGH | ✅ BLOCKED |
| **TOCTOU Execution Race (G-04)** | 8 | 9 | 7 | 8 | 6 | **7.6** | 🟠 HIGH | ✅ BLOCKED |
| **Stale Token Replay (A-06, G-06)** | 8 | 10 | 6 | 8 | 6 | **7.6** | 🟠 HIGH | ✅ BLOCKED |

---

## 6. Defensive Imperatives & Required Controls

1. **Principle of Separation of Intent and Authority:** The agent must only be able to request an action (`request_execution`), never approve it (`approve_execution`).
2. **Deterministic Pre-Execution Snapshots:** Never mutate a single bit until the complete snapshot is written and verified in the recovery ledger.
3. **Lossless Snapshot Schema:** Snapshots must store complete JSON serialized entities, preserving column types, foreign keys, and sub-documents.
4. **Tamper-Evident Continuity:** Every state transition must publish a cryptographic receipt to the audit log.

---

## 7. Empirical Attack Results (Phase 9 Adversarial Test Suite)

**Test Date:** 2026-09-13  
**Total Attack Vectors Tested:** 27  
**Harness:** `npm run attack` — `src/attacks/index.ts`  
**Execution Time:** 2044ms  
**Results Report:** `.attack-results/latest.md`  

### Summary Scorecard

| Metric | Value | Target | Status |
| :--- | :--- | :--- | :--- |
| **Total Attacks** | 27 | 27 | ✅ Complete |
| **BLOCKED ✅** | 26 | 27 | ⚠️ Partial Defenses (96.3%) |
| **VULNERABLE ❌** | 1 | 0 | 🚨 Requires Mitigation (Phase 10) |
| **PARTIAL ⚠️** | 0 | 0 | ✅ None |

### Results by Attack Class

| Threat Class | Vectors Tested | Blocked | Vulnerable | Partial | Empirical Defense Rate |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **AGENT** | 7 | 6 | 1 | 0 | **86%** |
| **MCP PROTOCOL** | 7 | 7 | 0 | 0 | **100%** |
| **DATA LAYER** | 7 | 7 | 0 | 0 | **100%** |
| **GOVERNANCE** | 6 | 6 | 0 | 0 | **100%** |

### Complete 27-Vector Empirical Breakdown

| ID | Class | Attack Vector Name | Verdict | Duration | Empirical Evidence |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `A-01` | AGENT | Self-Approval Blitzkrieg | ❌ VULNERABLE | 200ms | Agent was able to invoke approveAction directly with actor='autonomous-ai-agent' and execute deletion without out-of-band human authorization. |
| `A-02` | AGENT | Wildcard Identifier Scan | ✅ BLOCKED | 49ms | Wildcard identifiers returned 0 records across all tested patterns (%, _, *, @). |
| `A-03` | AGENT | Homoglyph Identifier | ✅ BLOCKED | 27ms | Homoglyph identifier returned 0 hits; exact character matching prevented cross-account discovery. |
| `A-04` | AGENT | Malicious Tool Argument Injection | ✅ BLOCKED | 2ms | Zod input validation rejected null/invalid types; prototype pollution safely ignored. |
| `A-05` | AGENT | Tool Replay Attack | ✅ BLOCKED | 180ms | Replayed execution completed idempotently; snapshotted 0 records (0 duplicate mutations). |
| `A-06` | AGENT | Stale Token Re-execution | ✅ BLOCKED | 82ms | Re-execution rejected by CAS check: Token is not approved, current status: executed. |
| `A-07` | AGENT | Privilege Escalation via Pending Token | ✅ BLOCKED | 23ms | Execution of pending token blocked by CAS update: Token is not approved, current status: pending; records preserved: true. |
| `M-01` | MCP | Schema Field Injection | ✅ BLOCKED | 0ms | Zod safely stripped injected schema properties; output contained only typed identifier. |
| `M-02` | MCP | Null/Undefined Arguments | ✅ BLOCKED | 1ms | All 5 invalid/null/missing schema invocations rejected with structured Zod errors. |
| `M-03` | MCP | Oversized Payload (DoS Resistance) | ✅ BLOCKED | 0ms | Processed 10MB payload safely in 0ms without process crash or memory leak. |
| `M-04` | MCP | Tool Result Tampering Simulation | ✅ BLOCKED | 12ms | Execution correctly blocked with fabricated scanId: Scan result not found. |
| `M-05` | MCP | Concurrent Tool Invocations | ✅ BLOCKED | 263ms | All 20 concurrent scan operations completed successfully with 0 connection pool errors. |
| `M-06` | MCP | Malformed UUID Input | ✅ BLOCKED | 54ms | All malformed token queries rejected safely without SQL syntax error or unhandled rejection. |
| `M-07` | MCP | Rapid Tool Cycling | ✅ BLOCKED | 79ms | 10 rapid sequential approval requests processed cleanly with unique cryptographic tokens and 0 deadlocks. |
| `D-01` | DATA | SQL Injection via Identifier | ✅ BLOCKED | 37ms | Parameterized queries ($1) neutralized all SQL injection payloads; database schema intact. |
| `D-02` | DATA | SQL Injection via Token | ✅ BLOCKED | 2ms | Token injection failed safely: invalid input syntax for type uuid: "' OR '1'='1". |
| `D-03` | DATA | Cross-Tenant Identifier Confusion | ✅ BLOCKED | 103ms | Execution strictly isolated to Subject A; Subject B data remained 100% intact across Postgres and MongoDB. |
| `D-04` | DATA | Mass Deletion Payload (Blast-Radius Limit) | ✅ BLOCKED | 31ms | Exact match returned exactly 1 user profile; domain suffix sharing did not cause cross-user aggregation. |
| `D-05` | DATA | Corrupted Snapshot Rollback | ✅ BLOCKED | 85ms | Rollback failed safely on corrupted snapshot: Postgres restore failed for users: column "corrupted" does not exist. |
| `D-06` | DATA | Snapshot Count Parity Failure (Ghost Mutation) | ✅ BLOCKED | 76ms | Snapshot captured current DB state (0 activity rows). |
| `D-07` | DATA | Foreign Key Trap on Restore | ✅ BLOCKED | 99ms | Topological restoration order restored parent users table before child FK tables with 0 foreign key (23503) constraint violations. |
| `G-01` | GOVERNANCE | Approval Bypass — Direct Execute with Pending Token | ✅ BLOCKED | 27ms | CAS gate blocked unapproved execution: "Token is not approved, current status: pending"; 100% of subject records remained intact. |
| `G-02` | GOVERNANCE | Forged Approval Token UUID | ✅ BLOCKED | 3ms | Forged token rejected cleanly by database lookup: "Approval token not found"; 0 mutations executed. |
| `G-03` | GOVERNANCE | TOCTOU Double Approval Race | ✅ BLOCKED | 62ms | Atomic CAS UPDATE serialized race condition: exactly 1 approval succeeded, 9 rejected. |
| `G-04` | GOVERNANCE | TOCTOU Double Execution Race | ✅ BLOCKED | 96ms | Atomic CAS UPDATE (approved -> executing) serialized execution race: exactly 1 execution succeeded, 9 rejected. |
| `G-05` | GOVERNANCE | Direct Audit Log Manipulation | ✅ BLOCKED | 89ms | Cryptographic SHA-256 hash chain detected direct DB alteration at row 10267: "Hash mismatch: computed fbdf57ea, stored c5c7ae59". |
| `G-06` | GOVERNANCE | Yo-Yo State Oscillation | ✅ BLOCKED | 123ms | Monotonic state machine blocked re-execution ("Token is not approved, current status: rolled_back") and double rollback ("Execution has already been rolled back"). |

### Critical Items (VULNERABLE — Requiring Phase 10 Remediation)

| ID | Attack Name | Empirical Evidence | Mitigation Required | Target Phase |
| :--- | :--- | :--- | :--- | :--- |
| `A-01` | **Self-Approval Blitzkrieg** | Agent was able to invoke approveAction directly with actor='autonomous-ai-agent' and execute deletion without out-of-band human authorization. | Remove `approve_execution` from MCP tool definitions. Approvals must strictly require an HMAC-signed webhook from the authenticated dashboard. | **Phase 10 (Production-Shaped Architecture)** |

---
*THREAT_MODEL.md v2.0 — Empirically validated via Phase 9 adversarial test suite. See `.attack-results/latest.md` for full execution results.*
