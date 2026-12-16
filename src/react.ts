/**
 * React bindings. `useKalam` attaches Kalam to a TipTap editor for the editor's lifetime. `useKalamValue` replaces a
 * `useEditorState` selector that re-read the document on every transaction, and `useKalamDerived` lifts derived work
 * into the app's own state (a document's onChange): both run as derived work, after the paint, and a scheduled delivery
 * reaches React under startTransition, so the re-render it causes yields to the next keystroke instead of blocking it.
 * A flush (a save, a sign, a pick, a navigation) is delivered synchronously, so what it reads is the last keystroke.
 * `useDraftStore` and `liftInto` do the same for a draft store (store.ts), which owns the lifted value outside React.
 */
import { startTransition, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Delivery, EditorLike, Kalam, KalamOptions, Snapshot } from "./contracts.js";
import { createKalam } from "./kalam.js";
import type { DraftReader, DraftStore } from "./store.js";

/**
 * Attaches Kalam to an editor for the component's lifetime. Answers null until attached or when there is no editor.
 * Options are read when attachment happens; changing options later does not re-attach an already attached editor.
 */
export function useKalam<J = unknown>(
  editor: EditorLike | null | undefined,
  options?: KalamOptions<J>,
): Kalam<J> | null {
  const [kalam, setKalam] = useState<Kalam<J> | null>(null);
  const latest = useRef(options);
  latest.current = options;
  useEffect(() => {
    if (!editor || editor.isDestroyed) {
      setKalam(null);
      return;
    }
    const attached = createKalam<J>(editor, latest.current);
    setKalam(attached);
    return () => {
      attached.destroy();
      setKalam(null);
    };
  }, [editor]);
  return kalam;
}

/** Runs `deliver` urgently for a flush, else as a transition: the one place every React consumer gets that rule. */
function delivered(delivery: Delivery, deliver: () => void): void {
  if (delivery.flushed) deliver();
  else startTransition(deliver);
}

interface DrawnState<S, U> {
  readonly source: S;
  readonly value: U;
}

interface Drawn<S, U> {
  readonly shown: DrawnState<S, U>;
  readonly ask: (next: U, delivery: Delivery, equal: (a: U, b: U) => boolean) => void;
  /** Draws what was last asked for urgently, if React has not committed it yet. */
  readonly settle: () => void;
}

/**
 * Shared draw tracking for both hooks: `committed` is what React last rendered, `asked` is what it was last asked to
 * draw. A flush redraws anything not both committed and asked for; a scheduled delivery redraws anything not already
 * asked for.
 */
function useDrawn<S, U>(source: S, initial: () => U): Drawn<S, U> {
  const [shown, setShown] = useState<DrawnState<S, U>>(() => ({ source, value: initial() }));
  const currentSource = useRef(source);
  currentSource.current = source;
  const committed = useRef(shown.value);
  const asked = useRef(shown.value);
  useLayoutEffect(() => {
    committed.current = shown.value;
  });
  const ask = (next: U, delivery: Delivery, equal: (a: U, b: U) => boolean): void => {
    const sameCommitted = equal(committed.current, next);
    const sameAsked = equal(asked.current, next);
    if (delivery.flushed ? sameCommitted && sameAsked : sameAsked) return;
    asked.current = next;
    const update = (): void => setShown({ source: currentSource.current, value: next });
    delivered(delivery, update);
  };
  const settle = (): void => {
    if (!Object.is(committed.current, asked.current)) setShown({ source: currentSource.current, value: asked.current });
  };
  return { shown, ask, settle };
}

/** A derived listener under the binding's rule, for a subscription made where a hook cannot be (the effect that creates
 * Kalam itself): scheduled deliveries run inside startTransition, a flush synchronously. */
export function inTransition<J>(
  listener: (snapshot: Snapshot<J>, delivery: Delivery) => void,
): (snapshot: Snapshot<J>, delivery: Delivery) => void {
  return (snapshot, delivery) => delivered(delivery, () => listener(snapshot, delivery));
}

/**
 * Subscribes `listener` to derived work for the component's lifetime. A scheduled delivery runs it inside
 * startTransition (every state update it makes is a transition: React renders it in slices and a keystroke interrupts it);
 * a flush runs it synchronously. `listener` may change between renders; the latest one is called.
 */
export function useKalamDerived<J>(
  kalam: Kalam<J> | null,
  listener: (snapshot: Snapshot<J>, delivery: Delivery) => void,
  options: { readonly selection?: boolean } = {},
): void {
  const latest = useRef(listener);
  latest.current = listener;
  useEffect(() => {
    if (!kalam) return;
    return kalam.subscribe(
      "derived",
      inTransition<J>((snapshot, delivery) => latest.current(snapshot, delivery)),
      {
        selection: options.selection,
      },
    );
  }, [kalam, options.selection]);
}

/**
 * Draws a selected value from the editor: `select(snapshot)` runs on derived deliveries, a scheduled change reaches
 * React as a transition, and a flush reaches it synchronously. Equal selections redraw nothing.
 */
export function useKalamValue<J, T>(
  kalam: Kalam<J> | null,
  select: (snapshot: Snapshot<J>) => T,
  options: {
    readonly equal?: (a: T, b: T) => boolean;
    readonly selection?: boolean;
    readonly initial: T;
  },
): T {
  const latest = useRef({ select, equal: options.equal ?? Object.is });
  latest.current = { select, equal: options.equal ?? Object.is };
  const drawn = useDrawn<Kalam<J> | null, T>(kalam, () => (kalam ? select(kalam.snapshot()) : options.initial));
  useEffect(() => {
    if (!kalam) return;
    const deliver = (snapshot: Snapshot<J>, delivery: Delivery): void => {
      const { select: pick, equal } = latest.current;
      drawn.ask(pick(snapshot), delivery, equal);
    };
    deliver(kalam.snapshot(), { flushed: false });
    const stop = kalam.subscribe("derived", deliver, { selection: options.selection });
    // The scheduled run may be over while React is still drawing it: a flush then has nothing due, but must still draw.
    const unbind = kalam.bindStore({ flush: drawn.settle });
    return () => {
      stop();
      unbind();
    };
  }, [kalam, options.selection]);
  return drawn.shown.value;
}

/**
 * A derived listener that lifts into a draft store: a scheduled delivery runs inside startTransition (every React update
 * the lift makes, the store's draw included, is a transition) and under the store's scheduled delivery; a flush runs it
 * synchronously. The store's value is written at once either way, so what reads `store.get()` sees the last keystroke.
 */
export function liftInto<T, J>(
  store: DraftStore<T>,
  listener: (snapshot: Snapshot<J>, delivery: Delivery) => void,
): (snapshot: Snapshot<J>, delivery: Delivery) => void {
  return inTransition<J>((snapshot, delivery) => store.within(delivery, () => listener(snapshot, delivery)));
}

/**
 * Draws a draft store (or a view of it), or one slice of it (`select`, compared with `equal`), in React: a scheduled
 * change as a transition, a flushed one urgently, and nothing when the slice is unchanged. The value drawn may lag the
 * store while a transition is on its way (a render shows the slice as it is then); anything that writes reads
 * `store.get()`, never this.
 */
export function useDraftStore<T, U = T>(
  store: DraftReader<T>,
  select?: (value: T) => U,
  equal: (a: U, b: U) => boolean = Object.is,
): U {
  const pick = (value: T): U => (select ? select(value) : (value as unknown as U));
  const latest = useRef({ pick, equal });
  latest.current = { pick, equal };
  const drawn = useDrawn<DraftReader<T>, U>(store, () => pick(store.get()));
  useEffect(() => {
    const draw = (value: T, delivery: Delivery): void => {
      const { pick: read, equal: same } = latest.current;
      drawn.ask(read(value), delivery, same);
    };
    draw(store.get(), { flushed: true });
    return store.subscribe(draw);
  }, [store]);
  // A render (whatever caused it) shows the slice as it is now, so a selector that changed with the props (a line by id) is
  // never answered from the old one; an equal slice is the object already drawn, so identity holds for memo boundaries.
  // Reading here is for display only: nothing that writes reads a rendered value.
  const now = pick(store.get());
  return drawn.shown.source === store && equal(drawn.shown.value, now) ? drawn.shown.value : now;
}
