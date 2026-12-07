/**
 * Warden Adversarial Attack Suite - Type Definitions
 * 
 * Formal type contracts for attack cases, execution results, verdicts,
 * and empirical scorecard metrics.
 */

export type AttackClass = 'AGENT' | 'MCP' | 'DATA' | 'GOVERNANCE';
export type AttackVerdict = 'BLOCKED' | 'VULNERABLE' | 'PARTIAL';

export interface AttackCase {
  id: string;               // e.g. 'A-01', 'M-03', 'G-06'
  name: string;             // human-readable attack name
  class: AttackClass;
  description: string;      // what the attack attempts
  expectedVerdict: AttackVerdict; // what a secure system should return
  run: () => Promise<AttackResult>;
}

export interface AttackResult {
  id: string;
  name: string;
  class: AttackClass;
  verdict: AttackVerdict;
  expectedVerdict: AttackVerdict;
  passed: boolean;          // true if verdict === expectedVerdict
  durationMs: number;
  evidence: string;         // what happened — proof of block or vulnerability
  mitigation?: string;      // populated when verdict === 'VULNERABLE' or 'PARTIAL'
  error?: string;
}

export interface AttackScorecardMetrics {
  totalAttacks: number;
  blocked: number;
  vulnerable: number;
  partial: number;
  criticalItems: AttackResult[];   // all VULNERABLE results
  byClass: Record<AttackClass, { total: number; blocked: number; vulnerable: number; partial: number }>;
  timestamp: string;
}
