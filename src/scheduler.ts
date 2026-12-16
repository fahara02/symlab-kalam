/** The browser scheduler: requestAnimationFrame, setTimeout and performance.now, plus contained scheduler calls. */
import type { Scheduler } from "./contracts.js";
import type { KalamFailure } from "./errors.js";

/** The scheduling part of Kalam's config, with its fallback and failure reporter. */
export interface SchedulerHost {
  readonly scheduler: Scheduler;
  readonly fallback: Scheduler;
  readonly report: (failure: KalamFailure) => void;
}

/** The browser's own scheduler. Never requestIdleCallback: under load idle never comes, and derived state would lag
 * without bound. */
export function browserScheduler(): Scheduler {
  const timeout = (run: () => void, ms: number): (() => void) => {
    const id = setTimeout(run, Math.max(0, ms));
    return () => clearTimeout(id);
  };
  const yieldTask = (run: () => void): (() => void) => {
    const host = globalThis as { readonly scheduler?: { readonly yield?: () => Promise<unknown> } };
    if (!host.scheduler || typeof host.scheduler.yield !== "function") return timeout(run, 0);
    let live = true;
    Promise.resolve(host.scheduler.yield()).then(
      () => {
        if (live) run();
      },
      () => {
        if (live) run();
      },
    );
    return () => {
      live = false;
    };
  };
  return {
    frame: (run) => {
      if (typeof requestAnimationFrame !== "function") return timeout(run, 16);
      const id = requestAnimationFrame(() => run());
      return () => cancelAnimationFrame(id);
    },
    timeout,
    yield: yieldTask,
    now: () => performance.now(),
  };
}

function isFunction(value: unknown): boolean {
  return typeof value === "function";
}

/** Cancels a scheduler handle and reports a throwing cancel. */
export function invokeCancel(host: SchedulerHost, cancel: (() => void) | undefined): void {
  if (!cancel) return;
  try {
    cancel();
  } catch (error) {
    host.report({ phase: "scheduler", error, option: "cancel" });
  }
}

function invokeScheduler(
  host: SchedulerHost,
  option: string,
  call: (scheduler: Scheduler) => () => void,
): (() => void) | undefined {
  const attempt = (scheduler: Scheduler): (() => void) | undefined => {
    try {
      const cancel = call(scheduler);
      if (!isFunction(cancel)) throw new TypeError(`Scheduler.${option} must return a cancel function.`);
      return cancel;
    } catch (error) {
      host.report({ phase: "scheduler", error, option });
      return undefined;
    }
  };
  const first = attempt(host.scheduler);
  if (first) return first;
  if (host.scheduler === host.fallback) return undefined;
  return attempt(host.fallback);
}

/** Requests a frame, falling back to the browser scheduler on failure. */
export function scheduleFrame(host: SchedulerHost, run: () => void): (() => void) | undefined {
  return invokeScheduler(host, "frame", (scheduler) => scheduler.frame(run));
}

/** Schedules a timeout, falling back to the browser scheduler on failure. */
export function scheduleTimeout(host: SchedulerHost, run: () => void, wait: number): (() => void) | undefined {
  return invokeScheduler(host, "timeout", (scheduler) => scheduler.timeout(run, wait));
}

/** Schedules a new task with scheduler.yield when present, else a zero timeout. */
export function scheduleTask(host: SchedulerHost, run: () => void): (() => void) | undefined {
  const yieldTask = host.scheduler.yield;
  if (!yieldTask) return scheduleTimeout(host, run, 0);
  try {
    const result = yieldTask.call(host.scheduler, run);
    if (typeof result === "function") return result;
    if (isThenable(result)) {
      let live = true;
      result.then(
        () => {
          if (live) run();
        },
        () => {
          if (live) run();
        },
      );
      return () => {
        live = false;
      };
    }
    throw new TypeError("Scheduler.yield must return a cancel function or a promise.");
  } catch (error) {
    host.report({ phase: "scheduler", error, option: "yield" });
    return scheduleTimeout(host, run, 0);
  }
}

function isThenable(value: unknown): value is PromiseLike<void> {
  return typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function";
}

/** Reads the scheduler clock, falling back and reporting a broken clock. */
export function nowOf(host: SchedulerHost): number {
  try {
    const now = host.scheduler.now();
    if (typeof now !== "number" || !Number.isFinite(now)) {
      throw new TypeError("Scheduler.now must return a finite number.");
    }
    return now;
  } catch (error) {
    host.report({ phase: "scheduler", error, option: "now" });
    if (host.scheduler === host.fallback) return Date.now();
    try {
      const now = host.fallback.now();
      return typeof now === "number" && Number.isFinite(now) ? now : Date.now();
    } catch (fallbackError) {
      host.report({ phase: "scheduler", error: fallbackError, option: "now" });
      return Date.now();
    }
  }
}
