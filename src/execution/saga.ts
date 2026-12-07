export interface SagaStep {
  name: string;
  system: string;
  forward: () => Promise<void>;
  compensate: () => Promise<void>;
}

/**
 * Coordinates sequential forward execution across distributed stores and
 * guarantees reverse-topological (LIFO) compensation on partial failure.
 */
export class SagaCoordinator {
  private executedSteps: SagaStep[] = [];

  async addAndExecute(step: SagaStep): Promise<void> {
    try {
      await step.forward();
      this.executedSteps.push(step);
    } catch (err) {
      await this.compensateAll(err as Error);
      throw err;
    }
  }

  async compensateAll(_triggerError: Error): Promise<void> {
    const compensationErrors: Error[] = [];

    while (this.executedSteps.length > 0) {
      const step = this.executedSteps.pop()!;
      try {
        await step.compensate();
      } catch (compErr) {
        compensationErrors.push(compErr as Error);
      }
    }

    if (compensationErrors.length > 0) {
      throw new Error(
        `Saga compensation encountered secondary errors: ${compensationErrors.map((e) => e.message).join(", ")}`
      );
    }
  }

  getExecutedStepCount(): number {
    return this.executedSteps.length;
  }
}
