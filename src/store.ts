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
import type { Delivery, Kalam, Snapshot } from "./kalam.js";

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

export interface DraftStoreOptions<T, J = unknown> {
  readonly initial: T;
  /** Bound at creation (see `bind`). */
  readonly kalam?: Kalam<J>;
  readonly lift?: (current: T, snapshot: Snapshot<J>) => T;
  /** Applied to every set: `share(current, next)`. With `shareEqual`, a part equal to the current one keeps its identity,
   *  so a slice selector compared by identity skips what a keystroke did not change. */
  readonly share?: (current: T, next: T) => T;
}

/**
 * Structural sharing: answers `next`, except that every part deeply equal to the same part of `previous` is the previous
 * object (all of it, when nothing changed). Plain objects and arrays are walked (arrays by index); anything else is
 * compared with Object.is. A key `atomic` answers true for is never walked: its value is taken from `next` whole.
 */
export function shareEqual<T>(previous: T, next: T, options: { readonly atomic?: (key: string) => boolean } = {}): T {
  const walk = (before: unknown, after: unknown, depth: number): unknown => {
    if (Object.is(before, after)) return before;
    if (Array.isArray(before) && Array.isArray(after)) {
      let same = before.length === after.length;
      const out = after.map((item, index) => { const kept = walk(before[index], item, depth + 1); if (!Object.is(kept, before[index])) same = false; return kept; });
      return same ? before : out;
    }
    if (plain(before) && plain(after)) {
      const keys = Object.keys(after);
      let same = keys.length === Object.keys(before).length;
      const out: Record<string, unknown> = {};
      for (const key of keys) {
        const kept = depth === 0 && options.atomic?.(key) ? after[key] : walk(before[key], after[key], depth + 1);
        if (!Object.is(kept, before[key]) || !(key in before)) same = false;
        out[key] = kept;
      }
      return same ? before : out;
    }
    return after;
  };
  return walk(previous, next, 0) as T;
}
const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

const FLUSHED: Delivery = Object.freeze({ flushed: true });

export function createDraftStore<T, J = unknown>(options: DraftStoreOptions<T, J>): DraftStore<T> {
  let value = options.initial, delivery: Delivery | undefined, drawPending = false;
  const listeners = new Set<DraftListener<T>>();
  const notify = (how: Delivery) => {
    drawPending = !how.flushed;
    for (const listener of [...listeners]) if (listeners.has(listener)) listener(value, how);
  };
  const store: DraftStore<T> = {
    get: () => value,
    set(next) {
      const given = typeof next === "function" ? (next as (current: T) => T)(value) : next;
      const resolved = options.share ? options.share(value, given) : given;
      if (Object.is(resolved, value)) return;
      value = resolved;
      notify(delivery ?? FLUSHED);
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    flush() { if (drawPending) notify(FLUSHED); },
    within(how, run) {
      if (delivery) { run(); return; }
      delivery = how;
      try { run(); } finally { delivery = undefined; }
    },
    bind(kalam, lift) {
      const stopLift = lift ? kalam.subscribe("derived", (snapshot, how) => store.within(how, () => store.set((current) => lift(current, snapshot)))) : undefined;
      const stopFlush = kalam.bindStore(store);
      return () => { stopLift?.(); stopFlush(); };
    },
    view(select) { return viewOf(store, select); },
  };
  if (options.kalam) store.bind(options.kalam, options.lift);
  return store;
}

function viewOf<T, U>(source: DraftReader<T>, select: (value: T) => U): DraftReader<U> {
  let held: { from: T; value: U } | undefined;
  const read = (from: T) => { if (!held || !Object.is(held.from, from)) held = { from, value: select(from) }; return held.value; };
  return {
    get: () => read(source.get()),
    subscribe: (listener) => source.subscribe((from, how) => listener(read(from), how)),
    flush: () => source.flush(),
  };
}

