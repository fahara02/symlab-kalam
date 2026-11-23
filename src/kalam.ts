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
import { browserScheduler, type Scheduler } from "./scheduler.js";

/** The part of a TipTap Editor Kalam uses (structural, so Kalam has no hard dependency on a TipTap version). */
export interface EditorLike {
  readonly state: { readonly doc: object; readonly selection: { readonly from: number; readonly to: number } };
  on(event: "transaction", listener: (props: { transaction: { readonly docChanged: boolean } }) => void): unknown;
  off(event: "transaction", listener: (props: { transaction: { readonly docChanged: boolean } }) => void): unknown;
  getJSON(): unknown;
  readonly isDestroyed?: boolean;
}

/** One document as every subscriber sees it: the same object until the document changes. */
export interface Snapshot<J = unknown> {
  /** Counts document changes since Kalam attached (0: the document it attached to). */
  readonly revision: number;
  /** The ProseMirror document node (immutable). */
  readonly doc: object;
  /** The document's JSON (after `normalize`), read once, on first use. */
  readonly json: J;
  /** The selection when this snapshot was delivered. */
  readonly selection: { readonly from: number; readonly to: number };
  /** A value derived from this document, computed once per document whoever asks (a text index, a word count). */
  memo<T>(key: string, derive: (snapshot: Snapshot<J>) => T): T;
}

export type Priority = "paint" | "derived";
/** How a derived delivery came: `scheduled` after the paint frame and the quiet gap, or `flush` (a save, a sign, a pick, a
 * navigation asked for the last keystroke now). A binding may defer scheduled work's re-render; a flush must land at once. */
export interface Delivery { readonly flushed: boolean }
export interface SubscribeOptions {
  /** Also deliver when only the selection moved (a dictation target). Default: document changes only. */
  readonly selection?: boolean;
}
export interface KalamOptions<J = unknown> {
  readonly scheduler?: Scheduler;
  /** Quiet gap after the paint frame before derived work runs (ms). */
  readonly quietMs?: number;
  /** The longest a change waits for derived work while typing continues (ms). */
  readonly deadlineMs?: number;
  /** Applied once to each document's JSON before any subscriber sees it. */
  readonly normalize?: (raw: unknown) => J;
}

export interface Kalam<J = unknown> {
  /** The current document's snapshot (never stale: built from the editor's state now). */
  snapshot(): Snapshot<J>;
  subscribe(priority: "derived", listener: (snapshot: Snapshot<J>, delivery: Delivery) => void, options?: SubscribeOptions): () => void;
  subscribe(priority: "paint", listener: (transaction: { readonly docChanged: boolean }) => void): () => void;
  /** Runs every pending derived subscriber now with the current snapshot, then flushes every bound store, and answers
   * the snapshot. Idempotent. */
  flush(): Snapshot<J>;
  /** A store this Kalam's `flush()` also flushes (a draft store's `bind` registers itself). Answers an unbind. */
  bindStore(store: { flush(): void }): () => void;
  /** Whether derived work is waiting. */
  pending(): boolean;
  destroy(): void;
}

// constant: the quiet gap after the paint frame (ms); longer than one frame, shorter than a brisk typist's keystroke gap
const QUIET_MS = 50;
// constant: the longest derived state may lag the document while typing continues (ms)
const DEADLINE_MS = 150;

interface Entry<J> { readonly listener: (snapshot: Snapshot<J>, delivery: Delivery) => void; readonly selection: boolean; due: boolean }
const SCHEDULED: Delivery = Object.freeze({ flushed: false }), FLUSHED: Delivery = Object.freeze({ flushed: true });

export function createKalam<J = unknown>(editor: EditorLike, options: KalamOptions<J> = {}): Kalam<J> {
  const scheduler = options.scheduler ?? browserScheduler();
  const quietMs = options.quietMs ?? QUIET_MS, deadlineMs = options.deadlineMs ?? DEADLINE_MS;
  const derived = new Set<Entry<J>>();
  const paint = new Set<(transaction: { readonly docChanged: boolean }) => void>();
  const stores = new Set<{ flush(): void }>();
  let revision = 0, heldDoc: object = editor.state.doc, held: SnapshotData<J> | undefined;
  let firstPendingAt: number | undefined, framed = true, destroyed = false;
  let cancelFrame: (() => void) | undefined, cancelTimer: (() => void) | undefined;

  const data = (): SnapshotData<J> => {
    const doc = editor.state.doc;
    if (doc !== heldDoc) { heldDoc = doc; revision += 1; held = undefined; }
    return (held ??= newData(doc, revision, () => editor.getJSON(), options.normalize));
  };
  const snapshot = (): Snapshot<J> => view(data(), editor.state.selection);

  const cancel = () => { cancelFrame?.(); cancelTimer?.(); cancelFrame = cancelTimer = undefined; };
  const run = (delivery: Delivery = SCHEDULED) => {
    cancel();
    firstPendingAt = undefined;
    if (destroyed) return;
    const due = [...derived].filter((entry) => entry.due);
    if (due.length === 0) return;
    const current = snapshot();
    for (const entry of due) {
      entry.due = false;
      if (derived.has(entry)) entry.listener(current, delivery);
    }
  };
  const arm = () => {
    if (destroyed) return;
    const now = scheduler.now();
    firstPendingAt ??= now;
    const wait = Math.max(0, Math.min(quietMs, firstPendingAt + deadlineMs - now));
    cancelTimer?.();
    // The timer may fire before the paint frame only if the deadline is already past; the work then waits for the frame.
    cancelTimer = scheduler.timeout(() => { cancelTimer = undefined; if (framed) run(); }, wait);
  };
  const onTransaction = ({ transaction }: { transaction: { readonly docChanged: boolean } }) => {
    if (destroyed || editor.isDestroyed) return;
    for (const listener of paint) listener(transaction);
    let any = false;
    for (const entry of derived) if (transaction.docChanged || entry.selection) { entry.due = true; any = true; }
    if (!any) return;
    // Derived work never runs before this transaction's paint frame.
    framed = false;
    cancelFrame?.();
    cancelFrame = scheduler.frame(() => {
      cancelFrame = undefined; framed = true;
      // A frame callback runs before the browser paints that frame, so overdue work goes to a macrotask after it.
      if (!cancelTimer) cancelTimer = scheduler.timeout(() => { cancelTimer = undefined; run(); }, 0);
    });
    arm();
  };
  editor.on("transaction", onTransaction);

  function subscribe(priority: Priority, listener: (value: never, delivery: never) => void, subscribeOptions: SubscribeOptions = {}): () => void {
    if (destroyed) return () => {};
    if (priority === "paint") {
      const paintListener = listener as (transaction: { readonly docChanged: boolean }) => void;
      paint.add(paintListener);
      return () => { paint.delete(paintListener); };
    }
    const entry: Entry<J> = { listener: listener as (snapshot: Snapshot<J>, delivery: Delivery) => void, selection: !!subscribeOptions.selection, due: false };
    derived.add(entry);
    return () => { derived.delete(entry); };
  }

  return {
    snapshot,
    subscribe: subscribe as Kalam<J>["subscribe"],
    flush: () => { run(FLUSHED); for (const store of [...stores]) store.flush(); return snapshot(); },
    bindStore: (store) => { if (destroyed) return () => {}; stores.add(store); return () => { stores.delete(store); }; },
    pending: () => [...derived].some((entry) => entry.due),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      cancel();
      editor.off("transaction", onTransaction);
      derived.clear(); paint.clear(); stores.clear();
    },
  };
}

interface SnapshotData<J> {
  readonly revision: number;
  readonly doc: object;
  json(): J;
  readonly memos: Map<string, unknown>;
}

function newData<J>(doc: object, revision: number, read: () => unknown, normalize?: (raw: unknown) => J): SnapshotData<J> {
  let json: { value: J } | undefined;
  return {
    revision, doc, memos: new Map(),
    json: () => (json ??= { value: normalize ? normalize(read()) : (read() as J) }).value,
  };
}

function view<J>(data: SnapshotData<J>, selection: { readonly from: number; readonly to: number }): Snapshot<J> {
  const snapshot: Snapshot<J> = {
    revision: data.revision,
    doc: data.doc,
    get json() { return data.json(); },
    selection: { from: selection.from, to: selection.to },
    memo<T>(key: string, derive: (snapshot: Snapshot<J>) => T): T {
      if (!data.memos.has(key)) data.memos.set(key, derive(snapshot));
      return data.memos.get(key) as T;
    },
  };
  return snapshot;
}
