/** How often {@link whenProgramsSettle} polls, as three's `compileAsync` does. */
const POLL_INTERVAL_MS = 10;

/**
 * @internal A program build {@link whenProgramsSettle} waits for: one of sparcoon's own, or one of
 * three's.
 */
export interface FXProgramBuild {
  /** Whether the program can be used without waiting: the build has ended, or nothing is left. */
  readonly settled: boolean;
  /**
   * Whether the build has not ended on a context that can tell when it does. `false` without
   * `KHR_parallel_shader_compile`.
   */
  readonly building: boolean;
  /** Waits for the build to end when it has not, and reads its outcome. */
  resolve(): unknown;
}

/**
 * @internal Resolves once every one of `programs` can be used or has failed. They are polled from
 * timers, never in the call, so the wait goes on while nothing renders. A program on a context
 * without `KHR_parallel_shader_compile` cannot be polled: it is waited for, one per timer
 * callback, so each wait is a pause of its own instead of one long pause.
 */
export function whenProgramsSettle(programs: readonly FXProgramBuild[]): Promise<void> {
  const pending = new Set(programs);
  if (pending.size === 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const check = (): void => {
      let waited = false;
      for (const program of pending) {
        if (program.settled) {
          pending.delete(program);
        } else if (!program.building && !waited) {
          program.resolve();
          pending.delete(program);
          waited = true;
        }
      }
      if (pending.size === 0) {
        resolve();
        return;
      }
      setTimeout(check, waited ? 0 : POLL_INTERVAL_MS);
    };
    setTimeout(check, 0);
  });
}
