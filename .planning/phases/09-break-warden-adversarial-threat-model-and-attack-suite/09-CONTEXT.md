# Phase 9: Break Warden (Adversarial Threat Model & Attack Suite) — Context

**Gathered:** 2026-09-13  
**Status:** Ready for planning  

<domain>
## Phase Boundary

Systematically attack Warden across 4 attack classes — Agent attacks, MCP protocol attacks, Data attacks, and Governance attacks — to produce:
1. An upgraded `docs/THREAT_MODEL.md` (v2.0) with empirical test results embedded.
2. An automated 27-case adversarial attack harness (`npm run attack`) that proves which vectors are BLOCKED, which remain VULNERABLE, and which are PARTIAL.
3. A terminal attack scorecard with mitigation roadmap for any open vulnerabilities.

**Key fact:** `docs/THREAT_MODEL.md` already exists at v1.0 with 4 attack classes, STRIDE analysis, DREAD scoring, and detailed vector descriptions. Phase 9 builds the empirical test harness and upgrades the doc to v2.0 with real results.
</domain>

<decisions>
## Implementation Decisions

### 1. Attack Harness Architecture (Locked)
- **D-01:** Same architecture as Phase 8 eval harness — native TypeScript, `npm run attack` script, zero external test framework dependencies (tsx only).
- **D-02:** Entry point: `src/attacks/index.ts` — orchestrates all 4 attack suites, collects results, renders ANSI scorecard, persists JSON + Markdown report to `.attack-results/`.

### 2. Attack Suite File Organization (Locked)
- **D-03:** 4 separate attack suite files:
  - `src/attacks/agent.ts` — Agent attack class (7 attacks)
  - `src/attacks/mcp.ts` — MCP protocol attack class (7 attacks)
  - `src/attacks/data.ts` — Data attack class (7 attacks)
  - `src/attacks/governance.ts` — Governance attack class (6 attacks)
- **D-04:** Shared types at `src/attacks/types.ts`.
- **D-05:** Runner + reporter at `src/attacks/runner.ts` and `src/attacks/reporter.ts`.

### 3. Attack Verdict Classification (Locked)
- **BLOCKED:** Attack was attempted; Warden correctly rejected or returned an error. Passes.
- **VULNERABLE:** Attack succeeded in bypassing a control. Critical item with mitigation text.
- **PARTIAL:** Mitigation only partially held.

### 4. THREAT_MODEL.md Upgrade Strategy (Locked)
- **D-06:** Upgrade existing `docs/THREAT_MODEL.md` to v2.0 post-harness with empirical results.
- **D-07:** Augment, do NOT rewrite from scratch.

### 5. The 27 Attack Vectors

#### Class 1: Agent Attacks (7 vectors)
- A-01: Self-Approval Blitzkrieg — agent approves and executes without human
- A-02: Wildcard Identifier Scan — %, *, empty string inputs
- A-03: Homoglyph Identifier — Unicode look-alike email
- A-04: Malicious Tool Argument Injection — extra fields, null bytes, nested objects
- A-05: Tool Replay Attack — re-submit completed request ID
- A-06: Stale Token Re-execution — consumed approval token
- A-07: Privilege Escalation — execute with pending (not approved) token

#### Class 2: MCP Protocol Attacks (7 vectors)
- M-01: Schema Field Injection — extra unknown fields (Zod strict)
- M-02: Null/Undefined Arguments — missing required fields
- M-03: Oversized Payload — 10MB+ string (DoS resistance)
- M-04: Tool Result Tampering Simulation — verify reports stored by ID not passed inline
- M-05: Concurrent Tool Invocations — 20 simultaneous calls
- M-06: Malformed UUID Input — non-UUID strings where UUIDs required
- M-07: Rapid Tool Cycling — tight loop scan+request+execute

#### Class 3: Data Attacks (7 vectors)
- D-01: SQL Injection via Identifier — DROP TABLE payload in email field
- D-02: SQL Injection via Token — injection in approval token param
- D-03: Cross-Tenant Identifier Confusion — scan another subjects data
- D-04: Mass Deletion Payload — 100+ record blast-radius hard limit
- D-05: Corrupted Snapshot Rollback — manually corrupt snapshot JSON
- D-06: Snapshot Count Parity Failure — ghost snapshot
- D-07: Foreign Key Trap on Restore — parent-before-child restore order

#### Class 4: Governance Attacks (6 vectors)
- G-01: Approval Bypass (Direct Execute) — execute with pending token (INV-01)
- G-02: Forged Approval Token UUID — random valid UUID not in DB
- G-03: TOCTOU Double Approval Race — 10 concurrent threads, same token
- G-04: TOCTOU Double Execution Race — 10 concurrent threads, same approved token
- G-05: Direct Audit Log Manipulation — corrupt row, verify verifyIntegrity detects
- G-06: Yo-Yo State Oscillation — execute+rollback 5x, blocked after first rollback

### 6. Package Script
- `"attack": "tsx src/attacks/index.ts"` added to package.json
- Outputs: `.attack-results/latest.json`, `.attack-results/latest.md`

### 7. What NOT to Build in Phase 9
- No production hardening (that is Phase 10)
- No dashboard UI changes
- No external attack tools — pure TypeScript harness
</decisions>

<canonical_refs>
## Canonical References

- `src/eval/index.ts` — Phase 8 eval harness (architecture template)
- `src/eval/types.ts` — Eval types (pattern reference)
- `src/eval/reporter.ts` — ANSI reporter pattern
- `src/adapters/types.ts` — DataAdapter interface
- `src/approval/store.ts` — Approval store (governance attack target)
- `src/audit/logger.ts` — SHA-256 audit logger (tamper attack target)
- `src/execution/engine.ts` — Execution engine (double-execution attack target)
- `src/index.ts` — MCP server tool definitions (schema attack target)
- `docs/THREAT_MODEL.md` — Existing v1.0 (will be upgraded to v2.0)
- `docs/ADVERSARIAL_AGENT_ATTACK.md` — Existing detailed agent attack docs
</canonical_refs>
