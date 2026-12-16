/** Public contracts shared by the Kalam runtime, store and React bindings. */
import type { KalamFailure } from "./errors.js";

/** When Kalam's deferred work may run. Injected, so ordering is tested deterministically and measured in a real browser. */
export interface Scheduler {
  /** Calls `run` at the next animation frame; answers a cancel. */
  frame(run: () => void): () => void;
  /** Calls `run` after `ms` milliseconds as a macrotask; answers a cancel. */
  timeout(run: () => void, ms: number): () => void;
  /** Calls `run` in a new task, yielding to input where supported; answers a cancel or a promise. */
  yield?(run: () => void): (() => void) | PromiseLike<void>;
  /** A monotonic clock in milliseconds. */
  now(): number;
}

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
  /** The document's JSON, read once: on first use, or before the run when there is a `normalize`. Plain values are
   * frozen. When `normalize` throws, this is the last document that normalized. */
  readonly json: J;
  /** The selection when this snapshot was delivered. */
  readonly selection: { readonly from: number; readonly to: number };
  /** A value derived from this document, computed once per document whoever asks (a text index, a word count). */
  memo<T>(derive: (snapshot: Snapshot<J>) => T): T;
  /** A value derived from this document under a shared key, computed once per document whoever asks. */
  memo<T>(key: string, derive: (snapshot: Snapshot<J>) => T): T;
}

/** The two delivery lanes: synchronous around the transaction, or deferred after the paint frame. */
export type Priority = "paint" | "derived";

/** How a derived delivery came: `scheduled` after the paint frame and the quiet gap, or `flush` (a save, a sign, a pick, a
 * navigation asked for the last keystroke now). A binding may defer scheduled work's re-render; a flush must land at once. */
export interface Delivery {
  /** True when the deliverer is a flush and must not be deferred. */
  readonly flushed: boolean;
}

/** Options for one derived subscription. */
export interface SubscribeOptions {
  /** Also deliver when only the selection moved (a dictation target). Default: document changes only. */
  readonly selection?: boolean;
}

/** Options read once when Kalam attaches to an editor. */
export interface KalamOptions<J = unknown> {
  /** Scheduler used for frames, timers and clocks. Defaults to the browser scheduler. */
  readonly scheduler?: Scheduler;
  /** Quiet gap after the paint frame before derived work runs (ms). Default: 50. */
  readonly quietMs?: number;
  /** The longest a change waits for derived work while typing continues (ms). Default: 150. */
  readonly deadlineMs?: number;
  /** Time budget for one scheduled slice before yielding between listeners (ms). Default: 8. */
  readonly sliceMs?: number;
  /** Applied once to each document's JSON before any subscriber sees it. */
  readonly normalize?: (raw: unknown) => J;
  /** Receives failures contained by Kalam: a throwing listener, hook, scheduler or host callback. */
  readonly onFailure?: (failure: KalamFailure) => void;
}

/** A store whose pending draw can be flushed with Kalam. */
export interface StoreLike {
  /** Flush pending work now. */
  flush(): void;
}

/** The handle attached to one editor. */
export interface Kalam<J = unknown> {
  /** The current document's snapshot (never stale: built from the editor's state now). */
  snapshot(): Snapshot<J>;
  /** Subscribe to derived work, delivered after paint or on flush. Answers an unsubscribe. */
  subscribe(
    priority: "derived",
    listener: (snapshot: Snapshot<J>, delivery: Delivery) => void,
    options?: SubscribeOptions,
  ): () => void;
  /** Subscribe to synchronous paint-path transaction work. Answers an unsubscribe. */
  subscribe(priority: "paint", listener: (transaction: { readonly docChanged: boolean }) => void): () => void;
  /** Runs every pending derived subscriber now with the current snapshot, then flushes every bound store, and answers
   * the snapshot. Idempotent. */
  flush(): Snapshot<J>;
  /** A store this Kalam's `flush()` also flushes (a draft store's `bind` registers itself). Answers an unbind. */
  bindStore(store: StoreLike): () => void;
  /** Whether derived work is waiting. */
  pending(): boolean;
  /** Detach from the editor, cancel pending work and drop subscribers. */
  destroy(): void;
}
