/** When Kalam's deferred work may run. Injected, so ordering is tested deterministically and measured in a real browser. */
export interface Scheduler {
  /** Calls `run` at the next animation frame; answers a cancel. */
  frame(run: () => void): () => void;
  /** Calls `run` after `ms` milliseconds as a macrotask; answers a cancel. */
  timeout(run: () => void, ms: number): () => void;
  /** A monotonic clock in milliseconds. */
  now(): number;
}

/** The browser's own: requestAnimationFrame, setTimeout and performance.now. Never requestIdleCallback: under load idle
 * never comes, and derived state would lag without bound. */
export function browserScheduler(): Scheduler {
  return {
    frame: (run) => {
      if (typeof requestAnimationFrame !== "function") return browserScheduler().timeout(run, 16);
      const id = requestAnimationFrame(() => run());
      return () => cancelAnimationFrame(id);
    },
    timeout: (run, ms) => {
      const id = setTimeout(run, Math.max(0, ms));
      return () => clearTimeout(id);
    },
    now: () => performance.now(),
  };
}
