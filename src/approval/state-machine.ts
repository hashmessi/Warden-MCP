export type ExecutionState =
  | "pending"
  | "approved"
  | "denied"
  | "executing"
  | "executed"
  | "rolled_back";

export class InvalidStateTransitionError extends Error {
  public readonly from: ExecutionState;
  public readonly to: ExecutionState;

  constructor(from: ExecutionState, to: ExecutionState) {
    super(`Invalid transition from '${from}' to '${to}'`);
    this.name = "InvalidStateTransitionError";
    this.from = from;
    this.to = to;
  }
}

export const VALID_TRANSITIONS: Record<ExecutionState, readonly ExecutionState[]> = {
  pending: ["approved", "denied"],
  approved: ["executing", "denied"],
  executing: ["executed", "rolled_back"],
  executed: ["rolled_back"],
  denied: [],
  rolled_back: [],
};

export function canTransition(from: ExecutionState, to: ExecutionState): boolean {
  const allowed = VALID_TRANSITIONS[from];
  return allowed ? allowed.includes(to) : false;
}

export function assertValidTransition(from: ExecutionState, to: ExecutionState): void {
  if (!canTransition(from, to)) {
    throw new InvalidStateTransitionError(from, to);
  }
}
