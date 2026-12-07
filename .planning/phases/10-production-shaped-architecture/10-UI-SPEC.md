# Phase 10 UI Design Contract: Multi-Approver Quorum & Role Views

**Phase:** 10 — Production-Shaped Architecture  
**Created:** 2026-11-12  
**Status:** Approved  
**Targets:** `dashboard/app/`

---

## 1. UI Boundary & Aesthetic Continuity

Adheres strictly to Warden's established dark-mode ops console aesthetic:
- **Base Background:** Deep slate `#0B0F17` / `#0D1117`
- **Card Background:** Neumorphic elevated dark surface `#161B22` with border `#30363D`
- **Text:** Primary `#F0F6FC`, Secondary `#8B949E`, Muted `#6E7681`
- **Risk Badges:**
  - `LOW`: Emerald `#238636` / `#3FB950`
  - `MEDIUM`: Amber `#9E6A03` / `#D29922`
  - `HIGH`: Orange `#BD561D` / `#F0883E`
  - `CRITICAL`: Crimson `#DA3633` / `#F85149`

---

## 2. Component Contracts

### A. Role Badge & Identity Switcher (Header)
- Located top-right of dashboard navbar.
- Displays current user identity: `username` + `role` (`Viewer` | `Operator` | `Approver` | `Admin`).
- Includes a quick demo role switcher dropdown to test permissions without manual header injection.
- Visual contract:
  - `Viewer`: Slate badge, read-only tag.
  - `Operator`: Sky-blue badge (`#388BFD`).
  - `Approver`: Purple badge (`#A371F7`).
  - `Admin`: Gold badge (`#F0883E`).

### B. Multi-Approver Quorum Progress Bar (Pending Action Card)
- Displays current quorum status on each approval card:
  - e.g. `Quorum: 1 of 2 Approvals Signed` or `Quorum: 2 of 3 Approvals Signed`.
- Visual progress bar:
  - Progress fraction: `signatures.length / required_approvals`.
  - Color dynamically matches `risk_tier`.
- Approver avatar pill list showing who has already signed with timestamp and role badge.
- Approver button state:
  - Active: "Sign Approval" (if user has `Approver` or `Admin` role and has not yet signed).
  - Disabled: "Signed" (if already signed by current user) or "Requires Approver Role" (for Viewers/Operators).
  - Disabled: "Self-Approval Restricted" (if current user requested the action).

### C. State Machine Monotonic Badge
- Replaces raw text status with typed badges:
  - `REQUESTED`: Pulsing yellow dot.
  - `APPROVED`: Solid amber dot (quorum satisfied, ready for execution).
  - `EXECUTING`: Spinning cyan ring.
  - `EXECUTED`: Green checkmark.
  - `ROLLED_BACK`: Muted purple undo icon.
  - `DENIED`: Red cross.

---

## 3. Interaction & Error States

- **Unauthorized Action**: Displays a toast alert: `"Access Denied: Role [X] does not have permission for [Y]"`.
- **Self-Approval Warning**: If an Operator attempts to approve their own request, displays inline notice: `"Separation of Duties Enforced: Another approver must sign this request."`.
- **Quorum Met Transition**: When final required signature is submitted, status badge immediately transitions from `pending` to `approved` and activates the "Execute Approved Action" button.
