/**
 * React bindings. `useKalam` attaches Kalam to a TipTap editor for the editor's lifetime. `useKalamValue` replaces a
 * `useEditorState` selector that re-read the document on every transaction: the selector runs as derived work, after
 * the paint, and its result reaches React under startTransition, so the next keystroke can interrupt the re-render.
 */
import { startTransition, useEffect, useRef, useState } from "react";
import { createKalam, type EditorLike, type Kalam, type KalamOptions, type Snapshot } from "./kalam.js";

export function useKalam<J = unknown>(editor: EditorLike | null | undefined, options?: KalamOptions<J>): Kalam<J> | null {
  const [kalam, setKalam] = useState<Kalam<J> | null>(null);
  const latest = useRef(options); latest.current = options;
  useEffect(() => {
    if (!editor || editor.isDestroyed) { setKalam(null); return; }
    const attached = createKalam<J>(editor, latest.current);
    setKalam(attached);
    return () => { attached.destroy(); setKalam(null); };
  }, [editor]);
  return kalam;
}

export function useKalamValue<J, T>(kalam: Kalam<J> | null, select: (snapshot: Snapshot<J>) => T, options: { readonly equal?: (a: T, b: T) => boolean; readonly selection?: boolean; readonly initial: T }): T {
  const latest = useRef({ select, equal: options.equal ?? Object.is });
  latest.current = { select, equal: options.equal ?? Object.is };
  const [value, setValue] = useState<T>(() => (kalam ? select(kalam.snapshot()) : options.initial));
  const shown = useRef(value); shown.current = value;
  useEffect(() => {
    if (!kalam) return;
    const deliver = (snapshot: Snapshot<J>) => {
      const next = latest.current.select(snapshot);
      if (latest.current.equal(shown.current, next)) return;
      shown.current = next;
      startTransition(() => setValue(next));
    };
    deliver(kalam.snapshot());
    return kalam.subscribe("derived", deliver, { selection: options.selection });
  }, [kalam, options.selection]);
  return value;
}
