// A page for react-binding.test.mjs: a component lifts Kalam's derived work into React state and renders slowly (about
// 300 ms of work), either through useKalamDerived (a transition) or a plain subscription (an urgent render).
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { createKalam } from "../../dist/index.js";
import { useKalamDerived } from "../../dist/react.js";

const listeners = new Set();
const editor = {
  state: { doc: {}, selection: { from: 0, to: 0 } },
  on: (_event, listener) => listeners.add(listener), off: (_event, listener) => listeners.delete(listener),
  getJSON: () => ({}),
  change() { editor.state = { ...editor.state, doc: {} }; for (const listener of [...listeners]) listener({ transaction: { docChanged: true } }); },
};
const kalam = createKalam(editor);
const busy = (ms) => { const until = performance.now() + ms; while (performance.now() < until); };
function Row({ revision }) { busy(0.5); return <li>{revision}</li>; }
function Slow({ revision }) { return <ul>{Array.from({ length: 600 }, (_, i) => <Row key={i} revision={revision} />)}</ul>; }
function ViaBinding() { const [revision, setRevision] = useState(0); useKalamDerived(kalam, (snapshot) => setRevision(snapshot.revision)); return <Slow revision={revision} />; }
function Urgent() { const [revision, setRevision] = useState(0); useEffect(() => kalam.subscribe("derived", (snapshot) => setRevision(snapshot.revision)), []); return <Slow revision={revision} />; }
function Page({ mode }) { return <>{mode === "binding" ? <ViaBinding /> : <Urgent />}</>; }

window.mount = (mode) => { createRoot(document.getElementById("root")).render(<Page mode={mode} />); };
window.change = () => editor.change();
window.flushed = () => { let revision; const stop = kalam.subscribe("derived", (s, d) => { revision = [s.revision, d.flushed]; }); editor.change(); kalam.flush(); stop(); return revision; };

// The draft store page: the lifted value (the document's revision) lives in a store drawn by useDraftStore, and the
// lift is a transition (liftInto). "mirror" is the pattern the store replaces: React state lifted as a transition and
// mirrored into a ref while rendering. A save flushes Kalam, then reads the draft: from the store, or from the ref.
import { flushSync } from "react-dom";
import { createDraftStore } from "../../dist/index.js";
import { liftInto, useDraftStore } from "../../dist/react.js";

const draftKalam = createKalam(editor), store = createDraftStore({ initial: 0 });
draftKalam.subscribe("derived", liftInto(store, (snapshot) => store.set(snapshot.revision)));
store.bind(draftKalam);
let redraw = () => {}, mirrored = { current: 0 };
function ViaStore() { const revision = useDraftStore(store); const [, setTick] = useState(0); redraw = () => setTick((n) => n + 1); return <Slow revision={revision} />; }
function Mirror() {
  const [revision, setRevision] = useState(0), [, setTick] = useState(0);
  mirrored.current = revision; redraw = () => setTick((n) => n + 1);
  useKalamDerived(draftKalam, (snapshot) => { setRevision(snapshot.revision); mirrored.current = snapshot.revision; });
  return <Slow revision={revision} />;
}
window.mountDraft = (mode) => { createRoot(document.getElementById("root")).render(mode === "store" ? <ViaStore /> : <Mirror />); };
/** An urgent draw of the host (anything else on the page changing), then a save that flushes first: answers what the
 * save read and the document's revision it should have read. */
window.urgentDrawThenSave = (mode) => {
  flushSync(() => redraw());
  draftKalam.flush();
  return { saved: mode === "store" ? store.get() : mirrored.current, typed: draftKalam.snapshot().revision };
};
