/**
 * Kalam: the keystroke paints first. Everything derived from the document (its JSON, a text index, word counts, the
 * app's state) runs after the paint frame, coalesced, from one read of each document that every subscriber shares.
 *
 * Timeline of one keystroke: the transaction applies and ProseMirror updates the DOM (synchronous `paint` subscribers
 * run here, and should be rare) -> the browser paints -> after that frame and a quiet gap (`quietMs`, default 50 ms, so
 * the work lands between keystrokes and never inside the input-to-next-frame window T10 measures) each `derived`
 * subscriber runs once with the latest snapshot. While typing continues the gap restarts, but no change waits longer
 * than `deadlineMs` (default 150 ms) after the first pending one. `flush()` runs all pending work at once; a save, a
 * sign, a pick and a navigation call it first, so they always carry the last keystroke.
 */
import type {
  Delivery,
  EditorLike,
  Kalam,
  KalamOptions,
  Priority,
  Scheduler,
  Snapshot,
  StoreLike,
  SubscribeOptions,
} from "./contracts.js";
import { failureReporter, KalamError } from "./errors.js";
import { browserScheduler } from "./scheduler.js";
import { newData, view, type FailureReporter, type SnapshotData } from "./snapshot.js";

// constant: the quiet gap after the paint frame (ms); longer than one frame, shorter than a brisk typist's keystroke gap
const QUIET_MS = 50;
// constant: the longest derived state may lag the document while typing continues (ms)
const DEADLINE_MS = 150;

const SCHEDULED: Delivery = Object.freeze({ flushed: false });
const FLUSHED: Delivery = Object.freeze({ flushed: true });

interface Entry<J> {
  readonly listener: (snapshot: Snapshot<J>, delivery: Delivery) => void;
  readonly selection: boolean;
  due: boolean;
}

type PaintListener = (transaction: { readonly docChanged: boolean }) => void;
type TransactionProps = { readonly transaction: { readonly docChanged: boolean } };

interface Config<J> {
  readonly scheduler: Scheduler;
  readonly quietMs: number;
  readonly deadlineMs: number;
  readonly normalize: ((raw: unknown) => J) | undefined;
  readonly report: FailureReporter;
}

interface Runtime<J> {
  readonly editor: EditorLike;
  readonly config: Config<J>;
  readonly derived: Set<Entry<J>>;
  readonly paint: Set<PaintListener>;
  readonly stores: Set<StoreLike>;
  revision: number;
  heldDoc: object;
  held: SnapshotData<J> | undefined;
  firstPendingAt: number | undefined;
  framed: boolean;
  destroyed: boolean;
  cancelFrame: (() => void) | undefined;
  cancelTimer: (() => void) | undefined;
  transactionListener: (props: TransactionProps) => void;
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

function validateEditor(value: unknown): asserts value is EditorLike {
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
      {
        option,
      },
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

function resolveConfig<J>(options: KalamOptions<J>): Config<J> {
  if (typeof options !== "object" || options === null) {
    throw new KalamError("INVALID_OPTIONS", "Kalam options must be an object.");
  }
  validateConfigScheduler(options);
  validateConfigHooks(options);
  return {
    scheduler: options.scheduler ?? browserScheduler(),
    quietMs: readDuration(options.quietMs, "quietMs", QUIET_MS, true),
    deadlineMs: readDuration(options.deadlineMs, "deadlineMs", DEADLINE_MS, false),
    normalize: options.normalize,
    report: failureReporter(options.onFailure),
  };
}

function initRuntime<J>(editor: EditorLike, config: Config<J>): Runtime<J> {
  return {
    editor,
    config,
    derived: new Set(),
    paint: new Set(),
    stores: new Set(),
    revision: 0,
    heldDoc: editor.state.doc,
    held: undefined,
    firstPendingAt: undefined,
    framed: true,
    destroyed: false,
    cancelFrame: undefined,
    cancelTimer: undefined,
    transactionListener: () => undefined,
  };
}

function invokeCancel(config: Config<unknown>, cancel: (() => void) | undefined): void {
  if (!cancel) return;
  try {
    cancel();
  } catch (error) {
    config.report({ phase: "scheduler", error });
  }
}

function scheduleFrame<J>(runtime: Runtime<J>, run: () => void): (() => void) | undefined {
  try {
    const cancel = runtime.config.scheduler.frame(run);
    if (!isFunction(cancel)) throw new TypeError("Scheduler.frame must return a cancel function.");
    return cancel;
  } catch (error) {
    runtime.config.report({ phase: "scheduler", error });
    return undefined;
  }
}

function scheduleTimeout<J>(runtime: Runtime<J>, run: () => void, wait: number): (() => void) | undefined {
  try {
    const cancel = runtime.config.scheduler.timeout(run, wait);
    if (!isFunction(cancel)) throw new TypeError("Scheduler.timeout must return a cancel function.");
    return cancel;
  } catch (error) {
    runtime.config.report({ phase: "scheduler", error });
    return undefined;
  }
}

function nowOf<J>(runtime: Runtime<J>): number {
  try {
    const now = runtime.config.scheduler.now();
    if (typeof now !== "number" || !Number.isFinite(now)) {
      throw new TypeError("Scheduler.now must return a finite number.");
    }
    return now;
  } catch (error) {
    runtime.config.report({ phase: "scheduler", error });
    return Date.now();
  }
}

function cancelTimers<J>(runtime: Runtime<J>): void {
  invokeCancel(runtime.config, runtime.cancelFrame);
  invokeCancel(runtime.config, runtime.cancelTimer);
  runtime.cancelFrame = undefined;
  runtime.cancelTimer = undefined;
}

function dataOf<J>(runtime: Runtime<J>): SnapshotData<J> {
  const doc = runtime.editor.state.doc;
  if (doc !== runtime.heldDoc) {
    runtime.heldDoc = doc;
    runtime.revision += 1;
    runtime.held = undefined;
  }
  runtime.held ??= newData({
    doc,
    revision: runtime.revision,
    read: () => runtime.editor.getJSON(),
    normalize: runtime.config.normalize,
    report: runtime.config.report,
  });
  return runtime.held;
}

function snapshotOf<J>(runtime: Runtime<J>): Snapshot<J> {
  return view(dataOf(runtime), runtime.editor.state.selection);
}

function arm<J>(runtime: Runtime<J>): void {
  if (runtime.destroyed) return;
  const now = nowOf(runtime);
  runtime.firstPendingAt ??= now;
  const wait = Math.max(0, Math.min(runtime.config.quietMs, runtime.firstPendingAt + runtime.config.deadlineMs - now));
  if (runtime.cancelTimer) invokeCancel(runtime.config, runtime.cancelTimer);
  // The timer may fire before the paint frame only if the deadline is already past; the work then waits for the frame.
  runtime.cancelTimer = scheduleTimeout(
    runtime,
    () => {
      runtime.cancelTimer = undefined;
      if (runtime.framed) runDue(runtime);
    },
    wait,
  );
}

function runDue<J>(runtime: Runtime<J>, delivery: Delivery = SCHEDULED): void {
  cancelTimers(runtime);
  runtime.firstPendingAt = undefined;
  if (runtime.destroyed) return;
  const due = [...runtime.derived].filter((entry) => entry.due);
  if (due.length === 0) return;
  const current = snapshotOf(runtime);
  for (const entry of due) {
    entry.due = false;
    if (!runtime.derived.has(entry)) continue;
    try {
      entry.listener(current, delivery);
    } catch (error) {
      runtime.config.report({ phase: "derived", error });
    }
  }
}

function notifyPaint<J>(runtime: Runtime<J>, transaction: { readonly docChanged: boolean }): void {
  for (const listener of [...runtime.paint]) {
    try {
      listener(transaction);
    } catch (error) {
      runtime.config.report({ phase: "paint", error });
    }
  }
}

function markDue<J>(runtime: Runtime<J>, transaction: { readonly docChanged: boolean }): boolean {
  let any = false;
  for (const entry of runtime.derived) {
    if (transaction.docChanged || entry.selection) {
      entry.due = true;
      any = true;
    }
  }
  return any;
}

function scheduleAfterPaint<J>(runtime: Runtime<J>): void {
  runtime.framed = false;
  if (runtime.cancelFrame) invokeCancel(runtime.config, runtime.cancelFrame);
  runtime.cancelFrame = scheduleFrame(runtime, () => {
    runtime.cancelFrame = undefined;
    runtime.framed = true;
    // A frame callback runs before the browser paints that frame, so overdue work goes to a macrotask after it.
    if (!runtime.cancelTimer) {
      runtime.cancelTimer = scheduleTimeout(
        runtime,
        () => {
          runtime.cancelTimer = undefined;
          runDue(runtime);
        },
        0,
      );
    }
  });
  if (!runtime.cancelFrame) runtime.framed = true;
}

function onTransaction<J>(runtime: Runtime<J>, props: TransactionProps): void {
  if (runtime.destroyed || runtime.editor.isDestroyed) return;
  notifyPaint(runtime, props.transaction);
  if (!markDue(runtime, props.transaction)) return;
  // Derived work never runs before this transaction's paint frame.
  scheduleAfterPaint(runtime);
  arm(runtime);
}

function subscribe<J>(
  runtime: Runtime<J>,
  priority: Priority,
  listener: ((snapshot: Snapshot<J>, delivery: Delivery) => void) | PaintListener,
  options: SubscribeOptions = {},
): () => void {
  if (runtime.destroyed) return () => undefined;
  if (!isFunction(listener)) {
    throw new KalamError("INVALID_OPTIONS", "Kalam listener must be a function.", { option: "listener" });
  }
  if (priority === "paint") {
    const paintListener = listener as PaintListener;
    runtime.paint.add(paintListener);
    return () => {
      runtime.paint.delete(paintListener);
    };
  }
  if (priority !== "derived") {
    throw new KalamError("INVALID_OPTIONS", 'Kalam priority must be "paint" or "derived".', { option: "priority" });
  }
  if (options.selection !== undefined && typeof options.selection !== "boolean") {
    throw new KalamError("INVALID_OPTIONS", "selection must be a boolean when present.", { option: "selection" });
  }
  const entry: Entry<J> = {
    listener: listener as (snapshot: Snapshot<J>, delivery: Delivery) => void,
    selection: Boolean(options.selection),
    due: false,
  };
  runtime.derived.add(entry);
  return () => {
    runtime.derived.delete(entry);
  };
}

function flush<J>(runtime: Runtime<J>): Snapshot<J> {
  runDue(runtime, FLUSHED);
  for (const store of [...runtime.stores]) {
    try {
      store.flush();
    } catch (error) {
      runtime.config.report({ phase: "host", error });
    }
  }
  return snapshotOf(runtime);
}

function bindStore<J>(runtime: Runtime<J>, store: StoreLike): () => void {
  if (!isRecord(store) || !isFunction(store.flush)) {
    throw new KalamError("INVALID_STORE", "A bound store must expose a flush() function.", { option: "store" });
  }
  if (runtime.destroyed) return () => undefined;
  runtime.stores.add(store);
  return () => {
    runtime.stores.delete(store);
  };
}

function pending<J>(runtime: Runtime<J>): boolean {
  return [...runtime.derived].some((entry) => entry.due);
}

function destroy<J>(runtime: Runtime<J>): void {
  if (runtime.destroyed) return;
  runtime.destroyed = true;
  cancelTimers(runtime);
  try {
    runtime.editor.off("transaction", runtime.transactionListener);
  } catch (error) {
    runtime.config.report({ phase: "host", error });
  }
  runtime.derived.clear();
  runtime.paint.clear();
  runtime.stores.clear();
}

function createHandle<J>(runtime: Runtime<J>): Kalam<J> {
  const subscribeHandle = (priority: Priority, listener: never, options?: SubscribeOptions): (() => void) =>
    subscribe(runtime, priority, listener, options);
  return {
    snapshot: () => snapshotOf(runtime),
    subscribe: subscribeHandle as unknown as Kalam<J>["subscribe"],
    flush: () => flush(runtime),
    bindStore: (store) => bindStore(runtime, store),
    pending: () => pending(runtime),
    destroy: () => destroy(runtime),
  };
}

/** Attaches Kalam to an editor and returns a handle for subscribing, flushing and tearing it down. */
export function createKalam<J = unknown>(editor: EditorLike, options: KalamOptions<J> = {}): Kalam<J> {
  validateEditor(editor);
  const config = resolveConfig(options);
  const runtime = initRuntime(editor, config);
  const transfer = (props: TransactionProps): void => onTransaction(runtime, props);
  runtime.transactionListener = transfer;
  runtime.editor.on("transaction", transfer);
  return createHandle(runtime);
}
