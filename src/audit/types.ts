export type AuditAction = 
  | "SCAN" 
  | "APPROVAL_REQUESTED" 
  | "APPROVAL_RECORDED"
  | "QUORUM_SATISFIED"
  | "APPROVED" 
  | "DENIED" 
  | "EXECUTED" 
  | "ROLLED_BACK"
  | "EXECUTION_STARTED"
  | "SNAPSHOT_TAKEN"
  | "EXECUTION_COMPLETED"
  | "EXECUTION_FAILED"
  | "ROLLBACK_COMPLETED";

export interface AuditEntry {
  id: number;
  timestamp: Date;
  action: AuditAction;
  actor: string;
  subject_hash: string | null;
  details: Record<string, any>;
  prev_hash: string;
  hash: string;
}

export interface CreateAuditEntryParams {
  action: AuditAction;
  actor: string;
  subject: string | null;
  details: Record<string, any>;
}
