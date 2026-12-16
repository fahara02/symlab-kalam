/** The browser scheduler: requestAnimationFrame, setTimeout and performance.now. */
import type { Scheduler } from "./contracts.js";

/**
 * The browser's own scheduler. Never requestIdleCallback: under load idle never comes, and derived state would lag
 * without bound.
 */
export function browserScheduler(): Scheduler {
  const timeout = (run: () => void, ms: number): (() => void) => {
    const id = setTimeout(run, Math.max(0, ms));
    return () => clearTimeout(id);
  };
  return {
    frame: (run) => {
      if (typeof requestAnimationFrame !== "function") return timeout(run, 16);
      const id = requestAnimationFrame(() => run());
      return () => cancelAnimationFrame(id);
    },
    timeout,
    now: () => performance.now(),
  };
}
