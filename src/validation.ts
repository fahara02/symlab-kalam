/** Validation of the editor contract and Kalam options. */
import type { EditorLike, KalamOptions, Scheduler } from "./contracts.js";
import { failureReporter, KalamError } from "./errors.js";
import { browserScheduler } from "./scheduler.js";
import type { FailureReporter } from "./snapshot.js";

// constant: the quiet gap after the paint frame (ms); longer than one frame, shorter than a brisk typist's keystroke gap
const QUIET_MS = 50;
// constant: the longest derived state may lag the document while typing continues (ms)
const DEADLINE_MS = 150;
// constant: time budget for one scheduled slice before yielding between listeners (ms)
const SLICE_MS = 8;

/** Resolved runtime configuration read once when Kalam attaches. */
export interface Config<J> {
  /** Scheduler provided by the caller or the browser default. */
  readonly scheduler: Scheduler;
  /** Browser scheduler used if the injected scheduler fails. */
  readonly fallback: Scheduler;
  /** Quiet gap after paint before derived work runs, in milliseconds. */
  readonly quietMs: number;
  /** Longest a change waits for derived delivery while typing continues, in milliseconds. */
  readonly deadlineMs: number;
  /** Time budget for one scheduled slice before yielding between listeners, in milliseconds. */
  readonly sliceMs: number;
  /** Optional normalization applied once per document JSON read. */
  readonly normalize: ((raw: unknown) => J) | undefined;
  /** Contained failure reporter. */
  readonly report: FailureReporter;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isFunction(value: unknown): boolean {
  return typeof value === "function";
}

function validateEditorState(state: unknown): asserts state is EditorLike["state"] {
  if (!isRecord(state) || !isRecord(state.doc) || !isRecord(state.selection)) {
    throw new KalamError("INVALID_EDITOR", "Editor state must expose doc and selection.");
  }
  const selection = state.selection;
  if (!Number.isFinite(selection.from) || !Number.isFinite(selection.to)) {
    throw new KalamError("INVALID_EDITOR", "Editor selection from and to must be finite numbers.");
  }
}

function validateEditorMethods(value: Record<string, unknown>): void {
  if (!isFunction(value.on) || !isFunction(value.off) || !isFunction(value.getJSON)) {
    throw new KalamError("INVALID_EDITOR", "Editor must expose on, off and getJSON functions.");
  }
  if (value.isDestroyed !== undefined && typeof value.isDestroyed !== "boolean") {
    throw new KalamError("INVALID_EDITOR", "Editor isDestroyed must be a boolean when present.");
  }
}

/** Validates the structural editor contract at the createKalam boundary. */
export function validateEditor(value: unknown): asserts value is EditorLike {
  if (!isRecord(value)) {
    throw new KalamError("INVALID_EDITOR", "Kalam requires an editor object with state, on, off and getJSON.");
  }
  validateEditorState(value.state);
  validateEditorMethods(value);
}

function validateScheduler(value: unknown): asserts value is Scheduler {
  if (!isRecord(value) || !isFunction(value.frame) || !isFunction(value.timeout) || !isFunction(value.now)) {
    throw new KalamError("INVALID_OPTIONS", "Scheduler must expose frame, timeout and now.", { option: "scheduler" });
  }
}

function readDuration(value: unknown, option: string, fallback: number, allowZero: boolean): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || (!allowZero && value === 0)) {
    throw new KalamError(
      "INVALID_OPTIONS",
      `${option} must be a finite ${allowZero ? "non-negative" : "positive"} number.`,
      { option },
    );
  }
  return value;
}

function validateConfigScheduler(options: KalamOptions<unknown>): void {
  if (options.scheduler !== undefined && !isRecord(options.scheduler)) {
    throw new KalamError("INVALID_OPTIONS", "Scheduler must expose frame, timeout and now.", { option: "scheduler" });
  }
  if (options.scheduler !== undefined) validateScheduler(options.scheduler);
}

function validateConfigHooks(options: KalamOptions<unknown>): void {
  if (options.normalize !== undefined && !isFunction(options.normalize)) {
    throw new KalamError("INVALID_OPTIONS", "normalize must be a function.", { option: "normalize" });
  }
  if (options.onFailure !== undefined && !isFunction(options.onFailure)) {
    throw new KalamError("INVALID_OPTIONS", "onFailure must be a function.", { option: "onFailure" });
  }
}

/** Validates options and resolves defaults for one Kalam attachment. */
export function resolveConfig<J>(options: KalamOptions<J>): Config<J> {
  if (typeof options !== "object" || options === null) {
    throw new KalamError("INVALID_OPTIONS", "Kalam options must be an object.");
  }
  validateConfigScheduler(options);
  validateConfigHooks(options);
  const scheduler = options.scheduler ?? browserScheduler();
  return {
    scheduler,
    fallback: options.scheduler ? browserScheduler() : scheduler,
    quietMs: readDuration(options.quietMs, "quietMs", QUIET_MS, true),
    deadlineMs: readDuration(options.deadlineMs, "deadlineMs", DEADLINE_MS, false),
    sliceMs: readDuration(options.sliceMs, "sliceMs", SLICE_MS, true),
    normalize: options.normalize,
    report: failureReporter(options.onFailure),
  };
}
