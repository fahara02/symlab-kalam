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
  const [value, setValue] = useState<T>(() => (kalam ? select(kalam.snapshot()) : options.initial));
  const shown = useRef(value);
  shown.current = value;
  useEffect(() => {
    if (!kalam) return;
    const deliver = (snapshot: Snapshot<J>, delivery: Delivery): void => {
      const next = latest.current.select(snapshot);
      if (latest.current.equal(shown.current, next)) return;
      shown.current = next;
      delivered(delivery, () => setValue(next));
    };
    deliver(kalam.snapshot(), { flushed: false });
    return kalam.subscribe("derived", deliver, { selection: options.selection });
  }, [kalam, options.selection]);
  return value;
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
  const [shown, setShown] = useState<{ store: DraftReader<T>; value: U }>(() => ({ store, value: pick(store.get()) }));
  // What React last committed, and what it was last asked to draw: a flush redraws only what has not been committed.
  const committed = useRef(shown.value);
  const asked = useRef(shown.value);
  useLayoutEffect(() => {
    committed.current = shown.value;
  });
  useEffect(() => {
    const draw = (value: T, delivery: Delivery): void => {
      const { pick: read, equal: same } = latest.current;
      const next = read(value);
      // A slice equal to what was asked for redraws nothing: a keystroke elsewhere in the draft leaves this component alone.
      if (delivery.flushed ? same(committed.current, next) && same(asked.current, next) : same(asked.current, next)) {
        return;
      }
      asked.current = next;
      const update = (): void => setShown({ store, value: next });
      if (delivery.flushed) update();
      else startTransition(update);
    };
    draw(store.get(), { flushed: true });
    return store.subscribe(draw);
  }, [store]);
  // A render (whatever caused it) shows the slice as it is now, so a selector that changed with the props (a line by id) is
  // never answered from the old one; an equal slice is the object already drawn, so identity holds for memo boundaries.
  // Reading here is for display only: nothing that writes reads a rendered value.
  const now = pick(store.get());
  return shown.store === store && equal(shown.value, now) ? shown.value : now;
}
