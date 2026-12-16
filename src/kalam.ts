/**
 * Kalam: the keystroke paints first. Everything derived from the document (its JSON, a text index, word counts, the
 * app's state) runs after the paint frame, coalesced, from one read of each document that every subscriber shares.
 *
 * Timeline of one keystroke: the transaction applies and ProseMirror updates the DOM (synchronous `paint` subscribers
 * run here, and should be rare) -> the browser paints -> after that frame and a quiet gap (`quietMs`, default 50 ms, so
 * the work lands between keystrokes and never inside the input-to-next-frame window T10 measures) each `derived`
 * subscriber runs once with the latest snapshot. While typing continues the gap restarts, but no change waits longer
 * than `deadlineMs` (default 150 ms) after the first pending one; when no frame arrives after a short grace past the
 * deadline (a hidden tab), the deadline wins and the work runs anyway. `flush()` runs all pending work at once; a save,
 * a sign, a pick and a navigation call it first, so they always carry the last keystroke.
 */
import type {
  Delivery,
  EditorLike,
  Kalam,
  KalamOptions,
  Priority,
  Snapshot,
  StoreLike,
  SubscribeOptions,
} from "./contracts.js";
import { KalamError } from "./errors.js";
import { invokeCancel, nowOf, scheduleFrame, scheduleTask, scheduleTimeout } from "./scheduler.js";
import { newData, view, type NormalizedCache, type SnapshotData } from "./snapshot.js";
import { resolveConfig, validateEditor, type Config } from "./validation.js";

const SCHEDULED: Delivery = Object.freeze({ flushed: false });
const FLUSHED: Delivery = Object.freeze({ flushed: true });
const FRAME_GRACE_MS = 16;
const RETRY_BASE_MS = 16;
const MAX_SNAPSHOT_RETRIES = 4;

interface Entry<J> {
  readonly listener: (snapshot: Snapshot<J>, delivery: Delivery) => void;
  readonly selection: boolean;
  due: boolean;
  /** Which transaction first made it due: the longest-waiting listener runs first. */
  since: number;
}

type PaintListener = (transaction: { readonly docChanged: boolean }) => void;
type TransactionProps = { readonly transaction: { readonly docChanged: boolean } };

interface SliceTask<J> {
  readonly entries: readonly Entry<J>[];
  readonly snapshot: Snapshot<J>;
  readonly generation: number;
  next: number;
  delivery: Delivery;
}

type CancelKey = "frame" | "timer" | "grace" | "retry" | "slice";
interface Runtime<J> {
  readonly editor: EditorLike;
  readonly config: Config<J>;
  readonly derived: Set<Entry<J>>;
  readonly paint: Set<PaintListener>;
  readonly stores: Set<StoreLike>;
  readonly lastJson: NormalizedCache<J>;
  readonly cancels: Partial<Record<CancelKey, () => void>>;
  revision: number;
  generation: number;
  heldDoc: object;
  held: SnapshotData<J> | undefined;
  lastSnapshot: Snapshot<J> | undefined;
  firstPendingAt: number | undefined;
  framed: boolean;
  destroyed: boolean;
  delivering: boolean;
  flushRequested: boolean;
  retryAttempts: number;
  slice: SliceTask<J> | undefined;
  transactionListener: (props: TransactionProps) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isFunction(value: unknown): boolean {
  return typeof value === "function";
}

function initRuntime<J>(editor: EditorLike, config: Config<J>): Runtime<J> {
  return {
    editor,
    config,
    derived: new Set(),
    paint: new Set(),
    stores: new Set(),
    lastJson: { value: undefined, has: false },
    revision: 0,
    generation: 0,
    heldDoc: editor.state.doc,
    held: undefined,
    lastSnapshot: undefined,
    firstPendingAt: undefined,
    framed: true,
    destroyed: false,
    delivering: false,
    flushRequested: false,
    retryAttempts: 0,
    slice: undefined,
    cancels: {},
    transactionListener: () => undefined,
  };
}

function cancelTimers<J>(runtime: Runtime<J>): void {
  for (const key of Object.keys(runtime.cancels) as CancelKey[]) {
    invokeCancel(runtime.config, runtime.cancels[key]);
    runtime.cancels[key] = undefined;
  }
  runtime.slice = undefined;
}

function abandonScheduled<J>(runtime: Runtime<J>): void {
  invokeCancel(runtime.config, runtime.cancels.slice);
  invokeCancel(runtime.config, runtime.cancels.retry);
  runtime.cancels.slice = undefined;
  runtime.cancels.retry = undefined;
  runtime.slice = undefined;
  runtime.retryAttempts = 0;
}

function dataOf<J>(runtime: Runtime<J>): SnapshotData<J> {
  const doc = runtime.editor.state.doc;
  if (doc !== runtime.heldDoc) {
    runtime.heldDoc = doc;
    runtime.held = undefined;
  }
  runtime.held ??= newData({
    doc,
    revision: runtime.revision,
    read: () => runtime.editor.getJSON(),
    normalize: runtime.config.normalize,
    report: runtime.config.report,
    cache: runtime.lastJson,
  });
  return runtime.held;
}

function snapshotOf<J>(runtime: Runtime<J>): Snapshot<J> {
  try {
    const snapshot = view(dataOf(runtime), runtime.editor.state.selection);
    runtime.lastSnapshot = snapshot;
    return snapshot;
  } catch (error) {
    runtime.config.report({ phase: "host", error, revision: runtime.revision, option: "snapshot" });
    if (runtime.lastSnapshot) return runtime.lastSnapshot;
    throw new KalamError("INVALID_EDITOR", "Unable to read the editor snapshot.", { cause: error });
  }
}

function armFrameGrace<J>(runtime: Runtime<J>): void {
  if (runtime.cancels.grace) return;
  const base = runtime.firstPendingAt ?? nowOf(runtime.config);
  const wait = Math.max(0, base + runtime.config.deadlineMs + FRAME_GRACE_MS - nowOf(runtime.config));
  runtime.cancels.grace = scheduleTimeout(
    runtime.config,
    () => {
      runtime.cancels.grace = undefined;
      runDue(runtime);
    },
    wait,
  );
}

function arm<J>(runtime: Runtime<J>): void {
  if (runtime.destroyed) return;
  const now = nowOf(runtime.config);
  runtime.firstPendingAt ??= now;
  const wait = Math.max(0, Math.min(runtime.config.quietMs, runtime.firstPendingAt + runtime.config.deadlineMs - now));
  if (runtime.cancels.timer) invokeCancel(runtime.config, runtime.cancels.timer);
  // When no frame arrives within the grace past the deadline (a hidden tab), the grace timer runs the work anyway.
  runtime.cancels.timer = scheduleTimeout(
    runtime.config,
    () => {
      runtime.cancels.timer = undefined;
      if (runtime.framed) runDue(runtime);
      else armFrameGrace(runtime);
    },
    wait,
  );
}

function deliverEntry<J>(runtime: Runtime<J>, entry: Entry<J>, current: Snapshot<J>, delivery: Delivery): Delivery {
  entry.due = false;
  if (runtime.destroyed || !runtime.derived.has(entry)) return delivery;
  try {
    entry.listener(current, delivery);
  } catch (error) {
    runtime.config.report({
      phase: "derived",
      error,
      revision: current.revision,
      flushed: delivery.flushed,
    });
  }
  if (!runtime.flushRequested) return delivery;
  runtime.flushRequested = false;
  return FLUSHED;
}

function clearRun<J>(entries: readonly Entry<J>[]): void {
  for (const entry of entries) entry.due = false;
}

/**
 * What is due, longest-waiting first. A key pressed between slices sends the rest of a run back to wait, so without
 * this order the last listeners would never run while someone types.
 */
function dueEntries<J>(runtime: Runtime<J>): Entry<J>[] {
  return [...runtime.derived].filter((entry) => entry.due).sort((a, b) => a.since - b.since);
}

function shouldPause<J>(runtime: Runtime<J>, task: SliceTask<J>, startedAt: number): boolean {
  if (task.next >= task.entries.length || task.delivery.flushed) return false;
  return nowOf(runtime.config) - startedAt >= runtime.config.sliceMs;
}

function pauseSlice<J>(runtime: Runtime<J>, task: SliceTask<J>): void {
  runtime.slice = task;
  const run = (): void => {
    if (runtime.slice !== task) return;
    runtime.slice = undefined;
    runtime.cancels.slice = undefined;
    if (!runtime.destroyed) runSlice(runtime, task);
  };
  runtime.cancels.slice = scheduleTask(runtime.config, run);
}

function deliverable<J>(runtime: Runtime<J>, entry: Entry<J> | undefined): entry is Entry<J> {
  return Boolean(entry?.due && !runtime.destroyed && runtime.derived.has(entry));
}

function runSlice<J>(runtime: Runtime<J>, task: SliceTask<J>): void {
  const startedAt = nowOf(runtime.config);
  runtime.delivering = true;
  try {
    while (task.next < task.entries.length) {
      const entry = task.entries[task.next];
      task.next += 1;
      if (!deliverable(runtime, entry)) continue;
      task.delivery = deliverEntry(runtime, entry, task.snapshot, task.delivery);
      if (runtime.destroyed || runtime.generation !== task.generation) return;
      if (shouldPause(runtime, task, startedAt)) {
        pauseSlice(runtime, task);
        return;
      }
    }
  } finally {
    runtime.delivering = false;
    runtime.flushRequested = false;
  }
}

function scheduleSnapshotRetry<J>(runtime: Runtime<J>, due: Entry<J>[], delivery: Delivery): void {
  if (runtime.retryAttempts >= MAX_SNAPSHOT_RETRIES) {
    runtime.retryAttempts = 0;
    clearRun(due);
    return;
  }
  const wait = RETRY_BASE_MS * 2 ** runtime.retryAttempts;
  runtime.retryAttempts += 1;
  runtime.cancels.retry = scheduleTimeout(
    runtime.config,
    () => {
      runtime.cancels.retry = undefined;
      runDue(runtime, delivery);
    },
    wait,
  );
  if (runtime.cancels.retry) return;
  runtime.retryAttempts = 0;
  clearRun(due);
}

function takeSnapshot<J>(runtime: Runtime<J>, due: Entry<J>[], delivery: Delivery): Snapshot<J> | undefined {
  let current: Snapshot<J> | undefined;
  try {
    current = snapshotOf(runtime);
  } catch {
    current = undefined;
  }
  if (!current) {
    scheduleSnapshotRetry(runtime, due, delivery);
    return undefined;
  }
  if (runtime.held && !runtime.held.valid()) {
    clearRun(due);
    return undefined;
  }
  runtime.retryAttempts = 0;
  return current;
}

function runDue<J>(runtime: Runtime<J>, delivery: Delivery = SCHEDULED): void {
  if (runtime.delivering) {
    if (delivery.flushed) runtime.flushRequested = true;
    return;
  }
  cancelTimers(runtime);
  runtime.firstPendingAt = undefined;
  if (runtime.destroyed) return;
  const due = dueEntries(runtime);
  if (due.length === 0) return;
  const current = takeSnapshot(runtime, due, delivery);
  if (!current) return;
  runSlice(runtime, { entries: due, snapshot: current, generation: runtime.generation, next: 0, delivery });
}

function notifyPaint<J>(runtime: Runtime<J>, transaction: { readonly docChanged: boolean }): void {
  for (const listener of [...runtime.paint]) {
    try {
      listener(transaction);
    } catch (error) {
      runtime.config.report({ phase: "paint", error, revision: runtime.revision });
    }
  }
}

function markDue<J>(runtime: Runtime<J>, transaction: { readonly docChanged: boolean }): boolean {
  let any = false;
  for (const entry of runtime.derived) {
    if (transaction.docChanged || entry.selection) {
      if (!entry.due) entry.since = runtime.generation;
      entry.due = true;
      any = true;
    }
  }
  return any;
}

function scheduleAfterPaint<J>(runtime: Runtime<J>): void {
  runtime.framed = false;
  if (runtime.cancels.frame) return;
  runtime.cancels.frame = scheduleFrame(runtime.config, () => {
    runtime.cancels.frame = undefined;
    runtime.framed = true;
    if (runtime.cancels.timer) return;
    if (runtime.cancels.grace) {
      invokeCancel(runtime.config, runtime.cancels.grace);
      runtime.cancels.grace = undefined;
    }
    // A frame callback runs before the browser paints that frame, so overdue work goes to a macrotask after it.
    runtime.cancels.timer = scheduleTimeout(
      runtime.config,
      () => {
        runtime.cancels.timer = undefined;
        runDue(runtime);
      },
      0,
    );
  });
  if (!runtime.cancels.frame) runtime.framed = true;
}

function onTransaction<J>(runtime: Runtime<J>, props: TransactionProps): void {
  if (runtime.destroyed || runtime.editor.isDestroyed) return;
  if (props.transaction.docChanged) {
    runtime.revision += 1;
    runtime.held = undefined;
  }
  notifyPaint(runtime, props.transaction);
  // A transaction nobody waits for (the caret moved) leaves a paused run or a retry to finish.
  if (!markDue(runtime, props.transaction)) return;
  runtime.generation += 1;
  abandonScheduled(runtime);
  // Derived work never runs before this transaction's paint frame, unless the deadline grace wins in a hidden tab.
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
    since: 0,
  };
  runtime.derived.add(entry);
  return () => {
    runtime.derived.delete(entry);
  };
}

function flush<J>(runtime: Runtime<J>): Snapshot<J> {
  const nested = runtime.delivering;
  runDue(runtime, FLUSHED);
  if (!nested) {
    for (const store of [...runtime.stores]) {
      try {
        store.flush();
      } catch (error) {
        runtime.config.report({ phase: "host", error, revision: runtime.revision, option: "store" });
      }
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
    runtime.config.report({ phase: "host", error, option: "editor.off" });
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
  let runtime: Runtime<J>;
  try {
    runtime = initRuntime(editor, config);
  } catch (error) {
    throw new KalamError("INVALID_EDITOR", "Unable to read the editor state.", { cause: error });
  }
  const transfer = (props: TransactionProps): void => {
    try {
      onTransaction(runtime, props);
    } catch (error) {
      runtime.config.report({ phase: "host", error, revision: runtime.revision, option: "transaction" });
    }
  };
  runtime.transactionListener = transfer;
  try {
    runtime.editor.on("transaction", transfer);
  } catch (error) {
    throw new KalamError("INVALID_EDITOR", "Editor rejected Kalam's transaction listener.", { cause: error });
  }
  return createHandle(runtime);
}
