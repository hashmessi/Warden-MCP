---
phase: 10
slug: 10-production-shaped-architecture
status: draft
nyquist_compliant: true
wave_0_complete: true
created: 2026-11-12
---

# Phase 10 — Validation Strategy

> Per-phase validation contract for feedback sampling during execution.

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | TypeScript + Custom Evaluation / Adversarial Harnesses |
| **Config file** | `tsconfig.json` |
| **Quick run command** | `npm run typecheck` |
| **Full suite command** | `npm run test:e2e && npm run eval && npm run attack` |
| **Estimated runtime** | ~6 seconds |

---

## Sampling Rate

- **After every task commit:** Run `npm run typecheck`
- **After every plan wave:** Run `npm run eval && npm run attack`
- **Before `/gsd-verify-work`:** Full suite must be green
- **Max feedback latency:** 10 seconds

---

## Per-Task Verification Map

| Task ID | Plan | Wave | Requirement | Test Type | Automated Command | File Exists | Status |
|---------|------|------|-------------|-----------|-------------------|-------------|--------|
| 10-01-01 | 01 | 1 | ARCH-01 | Unit/Integration | `npm run typecheck` | ✅ | ⬜ pending |
| 10-01-02 | 01 | 1 | ARCH-02 | Integration | `npm run typecheck` | ✅ | ⬜ pending |
| 10-02-01 | 02 | 2 | ARCH-03 | Integration | `npm run typecheck && npm run eval` | ✅ | ⬜ pending |
| 10-02-02 | 02 | 2 | ATTK-A01 | Security/Adversarial | `npm run attack -- --attack=A-01` | ✅ | ⬜ pending |
| 10-03-01 | 03 | 3 | ARCH-04 | State Machine / Unit | `npm run eval` | ✅ | ⬜ pending |
| 10-03-02 | 03 | 3 | ARCH-05 | Idempotency / CAS | `npm run eval` | ✅ | ⬜ pending |
| 10-04-01 | 04 | 4 | ARCH-06 | Distributed Saga | `npm run eval` | ✅ | ⬜ pending |
| 10-04-02 | 04 | 4 | ARCH-07 | Failure Matrix Suite | `npm run eval` | ✅ | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

---

## Wave 0 Requirements

- [x] Existing infrastructure covers all phase requirements (`tsx`, `pg`, `mongodb`, `src/eval`, `src/attacks`).

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| None | N/A | N/A | All phase behaviors have automated verification. |

*All phase behaviors have automated verification.*

---

## Validation Sign-Off

- [x] All tasks have `<automated>` verify or Wave 0 dependencies
- [x] Sampling continuity: no 3 consecutive tasks without automated verify
- [x] Wave 0 covers all missing test files
- [x] No watch-mode flags
- [x] Feedback latency ≤ 10s
