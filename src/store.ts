/**
 * The draft store: the app's state lifted from the editor, owned outside React. `get()` is the authoritative value at
 * every moment, so a save, a sign or a merge reads the last keystroke however far React's drawing lags behind it.
 *
 * Why it exists: a host that keeps its draft in React state and mirrors it into a ref while rendering tears when the
 * lift is a transition. An urgent render drawn while the transition is pending writes the older draft back into the
 * ref, and a save then sends stale fields. Here the value is written once, outside React, and React only draws it: a
 * set made inside a scheduled delivery is drawn as a transition (a keystroke interrupts it), any other set urgently, and
 * `flush()` (Kalam's own flush runs it for every bound store) draws the latest value urgently if a transition is still
 * on its way.
 */
import type { Delivery, Kalam, Snapshot } from "./contracts.js";
import { failureReporter, KalamError, type KalamFailure } from "./errors.js";
import type { FailureReporter } from "./snapshot.js";

/** A function told about every change to a draft. */
export type DraftListener<T> = (value: T, delivery: Delivery) => void;

/** What reads a draft: the store itself, or a view of it. */
export interface DraftReader<T> {
  /** The value now (authoritative, synchronous): never older than the last `set`. */
  get(): T;
  /** Called after every change with the value and how it should be drawn; answers an unsubscribe. */
  subscribe(listener: DraftListener<T>): () => void;
  /** Draws the latest value urgently if a scheduled (transition) draw is still on its way. */
  flush(): void;
}

/** The writable draft store owned outside React. */
export interface DraftStore<T> extends DraftReader<T> {
  /** Writes the value now. Drawn as a transition inside a scheduled delivery (`within`), urgently otherwise. */
  set(next: T | ((current: T) => T)): void;
  /** Runs `run` as `delivery`: each set it makes is drawn as `delivery` says. Nested calls keep the outer delivery. */
  within(delivery: Delivery, run: () => void): void;
  /** Lifts a Kalam's derived work into this store: each delivery runs `lift` (if given) under the delivery, and the
   *  Kalam's `flush()` flushes this store. Answers an unbind. */
  bind<J>(kalam: Kalam<J>, lift?: (current: T, snapshot: Snapshot<J>) => T): () => void;
  /** A read-only view: `select(value)`, computed once per value. Its flush is the store's. */
  view<U>(select: (value: T) => U): DraftReader<U>;
}

/** Options for creating a draft store. */
export interface DraftStoreOptions<T, J = unknown> {
  /** Initial draft value. */
  readonly initial: T;
  /** Bound at creation (see `bind`). */
  readonly kalam?: Kalam<J>;
  /** Lift applied to each snapshot from the bound Kalam. */
  readonly lift?: (current: T, snapshot: Snapshot<J>) => T;
  /** Applied to every set: `share(current, next)`. With `shareEqual`, a part equal to the current one keeps its identity,
   *  so a slice selector compared by identity skips what a keystroke did not change. */
  readonly share?: (current: T, next: T) => T;
  /** Receives failures contained by the store, such as a throwing listener. */
  readonly onFailure?: (failure: KalamFailure) => void;
}

interface ShareOptions {
  readonly atomic?: (key: string) => boolean;
}

interface WalkState {
  readonly options: ShareOptions;
  readonly active: Set<object>;
}

interface StoreState<T, J> {
  readonly options: DraftStoreOptions<T, J>;
  readonly listeners: Set<DraftListener<T>>;
  readonly report: FailureReporter;
  value: T;
  delivery: Delivery | undefined;
  drawPending: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isPlain(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Structural sharing: answers `next`, except that every part deeply equal to the same part of `previous` is the previous
 * object (all of it, when nothing changed). Plain objects and arrays are walked (arrays by index); anything else is
 * compared with Object.is. A key `atomic` answers true for is never walked: its value is taken from `next` whole.
 * Cycles terminate by taking the cyclic target from `next`.
 */
export function shareEqual<T>(previous: T, next: T, options: ShareOptions = {}): T {
  return walk(previous, next, 0, { options, active: new Set() }) as T;
}

function canWalk(before: unknown, state: WalkState): before is object {
  return typeof before === "object" && before !== null && !state.active.has(before);
}

function walk(before: unknown, after: unknown, depth: number, state: WalkState): unknown {
  if (Object.is(before, after)) return before;
  if (!canWalk(before, state)) return after;
  if (Array.isArray(before) && Array.isArray(after)) return walkArray(before, after, depth, state);
  if (isPlain(before) && isPlain(after)) return walkObject(before, after, depth, state);
  return after;
}

function walkArray(before: unknown[], after: unknown[], depth: number, state: WalkState): unknown[] {
  state.active.add(before);
  try {
    let same = before.length === after.length;
    const out = after.map((item, index) => {
      const kept = walk(before[index], item, depth + 1, state);
      if (!Object.is(kept, before[index])) same = false;
      return kept;
    });
    return same ? before : out;
  } finally {
    state.active.delete(before);
  }
}

function walkObject(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  depth: number,
  state: WalkState,
): Record<string, unknown> {
  state.active.add(before);
  try {
    const keys = Object.keys(after);
    let same = keys.length === Object.keys(before).length;
    const out: Record<string, unknown> = {};
    for (const key of keys) {
      const kept =
        depth === 0 && state.options.atomic?.(key) ? after[key] : walk(before[key], after[key], depth + 1, state);
      if (!Object.is(kept, before[key]) || !(key in before)) same = false;
      out[key] = kept;
    }
    return same ? before : out;
  } finally {
    state.active.delete(before);
  }
}

function isKalamLike(value: unknown): boolean {
  return isRecord(value) && typeof value.subscribe === "function" && typeof value.bindStore === "function";
}

function validateFunctionOption(options: Record<string, unknown>, option: string): void {
  const value = options[option];
  if (value !== undefined && typeof value !== "function") {
    throw new KalamError("INVALID_OPTIONS", `${option} must be a function.`, { option });
  }
}

function validateStoreOptions<T, J>(options: DraftStoreOptions<T, J>): void {
  if (typeof options !== "object" || options === null || !("initial" in options)) {
    throw new KalamError("INVALID_OPTIONS", "createDraftStore requires an options object with initial.", {
      option: "options",
    });
  }
  const record = options as unknown as Record<string, unknown>;
  validateFunctionOption(record, "share");
  validateFunctionOption(record, "lift");
  validateFunctionOption(record, "onFailure");
  if (options.kalam !== undefined && !isKalamLike(options.kalam)) {
    throw new KalamError("INVALID_OPTIONS", "kalam must be a Kalam instance.", { option: "kalam" });
  }
}

function validateDelivery(delivery: unknown): asserts delivery is Delivery {
  if (!isRecord(delivery) || typeof delivery.flushed !== "boolean") {
    throw new KalamError("INVALID_DELIVERY", "A delivery must be an object with a boolean flushed field.");
  }
}

function validateListener(listener: unknown): void {
  if (typeof listener !== "function") {
    throw new KalamError("INVALID_OPTIONS", "Draft store listener must be a function.", { option: "listener" });
  }
}

function validateSelect(select: unknown): void {
  if (typeof select !== "function") {
    throw new KalamError("INVALID_OPTIONS", "View selector must be a function.", { option: "select" });
  }
}

const FLUSHED: Delivery = Object.freeze({ flushed: true });

function notify<T, J>(state: StoreState<T, J>, how: Delivery): void {
  state.drawPending = !how.flushed;
  for (const listener of [...state.listeners]) {
    if (!state.listeners.has(listener)) continue;
    try {
      listener(state.value, how);
    } catch (error) {
      state.report({ phase: "store", error, option: "listener" });
    }
  }
}

function setValue<T, J>(state: StoreState<T, J>, next: T | ((current: T) => T)): void {
  const given = typeof next === "function" ? (next as (current: T) => T)(state.value) : next;
  const resolved = state.options.share ? state.options.share(state.value, given) : given;
  if (Object.is(resolved, state.value)) return;
  state.value = resolved;
  notify(state, state.delivery ?? FLUSHED);
}

function subscribeToStore<T, J>(state: StoreState<T, J>, listener: DraftListener<T>): () => void {
  validateListener(listener);
  state.listeners.add(listener);
  return () => {
    state.listeners.delete(listener);
  };
}

function withinDelivery<T, J>(state: StoreState<T, J>, how: Delivery, run: () => void): void {
  validateDelivery(how);
  if (state.delivery) {
    run();
    return;
  }
  state.delivery = how;
  try {
    run();
  } finally {
    state.delivery = undefined;
  }
}

function bindToKalam<T, J>(
  store: DraftStore<T>,
  kalam: Kalam<J>,
  lift?: (current: T, snapshot: Snapshot<J>) => T,
): () => void {
  if (!isKalamLike(kalam)) {
    throw new KalamError("INVALID_OPTIONS", "kalam must be a Kalam instance.", { option: "kalam" });
  }
  if (lift !== undefined && typeof lift !== "function") {
    throw new KalamError("INVALID_OPTIONS", "lift must be a function.", { option: "lift" });
  }
  const stopLift = lift
    ? kalam.subscribe("derived", (snapshot, how) =>
        store.within(how, () => store.set((current) => lift(current, snapshot))),
      )
    : undefined;
  const stopFlush = kalam.bindStore(store);
  return () => {
    stopLift?.();
    stopFlush();
  };
}

function createStoreApi<T, J>(state: StoreState<T, J>): DraftStore<T> {
  const api: DraftStore<T> = {
    get: () => state.value,
    set: (next) => setValue(state, next),
    subscribe: (listener) => subscribeToStore(state, listener),
    flush: () => {
      if (state.drawPending) notify(state, FLUSHED);
    },
    within: (how, run) => withinDelivery(state, how, run),
    bind: (kalam, lift) => bindToKalam(api, kalam, lift),
    view: (select) => {
      validateSelect(select);
      return viewOf(api, select);
    },
  };
  return api;
}

/** Creates a draft store whose authoritative value lives outside React and may bind to a Kalam. */
export function createDraftStore<T, J = unknown>(options: DraftStoreOptions<T, J>): DraftStore<T> {
  validateStoreOptions(options);
  const state: StoreState<T, J> = {
    options,
    listeners: new Set(),
    report: failureReporter(options.onFailure),
    value: options.initial,
    delivery: undefined,
    drawPending: false,
  };
  const store = createStoreApi(state);
  if (options.kalam) store.bind(options.kalam, options.lift);
  return store;
}

function viewOf<T, U>(source: DraftReader<T>, select: (value: T) => U): DraftReader<U> {
  let held: { from: T; value: U } | undefined;
  const read = (from: T): U => {
    if (!held || !Object.is(held.from, from)) held = { from, value: select(from) };
    return held.value;
  };
  return {
    get: () => read(source.get()),
    subscribe: (listener) => source.subscribe((from, how) => listener(read(from), how)),
    flush: () => source.flush(),
  };
}
