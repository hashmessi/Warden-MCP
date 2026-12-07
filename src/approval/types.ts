export type ApprovalStatus = "pending" | "approved" | "denied" | "executing" | "executed" | "rolled_back";
export type ExecutionAction = "delete" | "anonymize";
export type RiskTier = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

export interface ApprovalSignature {
  approverId: string;
  approverName: string;
  role: string;
  signedAt: string;
}

export interface PendingAction {
  token: string;           // crypto.randomUUID() — unique approval token
  scanId: string;          // links to ScanResult in scanner.ts scanStore
  reportId?: string;       // links to ImpactReport if generated
  impactReport?: Record<string, any>; // Stored impact report
  action: ExecutionAction; // what will be done if approved
  status: ApprovalStatus;
  riskTier: RiskTier;
  requiredApprovals: number;
  signatures: ApprovalSignature[];
  requestedBy?: string;
  idempotencyKey?: string;
  executionId?: string;
  requestedAt: string;     // ISO8601
  resolvedAt?: string;     // ISO8601 when approved or denied
  resolvedBy?: string;     // actor string
}
