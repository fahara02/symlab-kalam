// Kalam T10 harness page. One real TipTap editor holding a prescription-size document on a fit-zoomed A4 sheet, with
// MedDesk's keystroke-to-second-frame measure, under simulated main-thread load. The URL chooses the arm:
//   arm=baseline  MedDesk's wiring today: getJSON + normalize, a React state lift, a whole-document text index and the
//                 Studio selector walk, all synchronous in the transaction (onUpdate / useEditorState).
//   arm=kalam     The same derived work, registered as Kalam derived subscribers (useKalam / useKalamValue).
//   arm=bare      No derived work at all: ProseMirror, the zoomed paper and a workspace that never re-renders (a diagnostic).
// Other parameters: fit=zoom|transform (default zoom, as MedDesk's paper: CSS `zoom`), load=0 (no simulated load),
// tree=N (how many chart rows the workspace re-renders; default 240), server=ms (simulated save round trip),
// busy=ms&period=ms (the simulated load; default 45 every 97, as Ison), work=N (each derived computation done N times,
// to model a heavier editor than this one; default 1, the shape and cost reproduced here).
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { memo, startTransition, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { useKalam, useKalamValue } from "../dist/react.js";
import { deepEqual, documentText, normalize, prescriptionSnapshot, reportRange, studioState, textIndex } from "./derived.js";
import { MedicationBlock, MEDICINES, prescriptionDocument, RecordField } from "./prescription.js";

const params = new URLSearchParams(location.search);
const ARM = params.get("arm") ?? "baseline";
if (!["baseline", "kalam", "bare"].includes(ARM)) throw new Error(`Unknown arm ${ARM}`);
const FIT = params.get("fit") ?? "zoom";
const LOAD = params.get("load") !== "0";
const TREE = Number(params.get("tree") ?? 240);
const SERVER_MS = Number(params.get("server") ?? 150);
// constant: Ison's simulated page load (busy ms, period ms)
const BUSY_MS = Number(params.get("busy") ?? 45), PERIOD_MS = Number(params.get("period") ?? 97);
const WORK = Math.max(1, Number(params.get("work") ?? 1));
/** The derived computation, done WORK times (the extra results are discarded). */
const heavy = (compute) => { for (let i = 1; i < WORK; i++) compute(); return compute(); };
const normalized = (raw) => heavy(() => normalize(raw));
// constant: A4 at 96 dpi (px), MedDesk's sheet
const A4_WIDTH = 794, A4_HEIGHT = 1123;
// constant: MedDesk's fit zoom floor (usePaperZoom PAPER_ZOOM_MIN) and its laptop floor
const ZOOM_MIN = 30, ZOOM_LAPTOP_MIN = 60;

// ---- editorTiming.ts, reproduced: input -> second animation frame -> performance.measure ---------------------------
function startEditorTiming(surface, action, current = () => true) {
  const name = `meddesk.editor.${surface}.${action}`, startName = `${name}.start`, endName = `${name}.end`;
  let start, live = true, frame;
  try { performance.clearMarks(startName); start = performance.mark(startName).startTime; } catch { /* optional */ }
  const active = () => current() && document.visibilityState !== "hidden";
  const close = () => {
    if (!live) return false;
    live = false;
    if (frame !== undefined) cancelAnimationFrame(frame);
    try { performance.clearMarks(startName); performance.clearMarks(endName); } catch { /* optional */ }
    return true;
  };
  const finish = (outcome) => {
    if (!live) return;
    if (start !== undefined && active()) try {
      const end = performance.mark(endName).startTime, measured = `${name}.${outcome}`;
      performance.clearMeasures(measured);
      performance.measure(measured, { start, end, detail: { surface, action, outcome } });
    } catch { /* optional */ }
    close();
  };
  return {
    finish,
    paint: () => {
      if (!live || frame !== undefined) return;
      if (!active()) { close(); return; }
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => finish("painted")); });
    },
  };
}

/** useEditorTimings' listeners: a printable key (or a beforeinput without its key) starts one keystroke measure. */
function useEditorTimings(root, selector) {
  useEffect(() => {
    const box = root.current;
    let keyTarget = null;
    const matches = (event) => event.target instanceof Element && !!event.target.closest(selector);
    const begin = () => startEditorTiming("prescription", "keystroke", () => !!box?.isConnected).paint();
    const input = (event) => {
      if (!matches(event)) return;
      if (keyTarget === event.target) { keyTarget = null; return; }
      begin();
    };
    const key = (event) => {
      if (!matches(event) || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      if (event.key.length !== 1 && !["Enter", "Backspace", "Delete"].includes(event.key)) return;
      keyTarget = event.target; begin();
    };
    const released = () => { keyTarget = null; };
    box.addEventListener("keydown", key, true); box.addEventListener("keyup", released, true);
    box.addEventListener("beforeinput", input, true);
    return () => {
      box.removeEventListener("keydown", key, true); box.removeEventListener("keyup", released, true);
      box.removeEventListener("beforeinput", input, true);
    };
  }, [root, selector]);
}

// ---- a trace of where main-thread time went, to attribute any keystroke over budget ---------------------------------
// busy: the simulated load; derived: the derived work (synchronous in baseline, Kalam subscribers in kalam);
// render: the workspace tree from render start to commit (it may yield in between under startTransition).
const trace = { busy: [], derived: [], render: [] };
window.__trace = trace;
const timed = (kind, run) => { const start = performance.now(); try { return run(); } finally { trace[kind].push([start, performance.now()]); } };

// ---- the simulated load: 45 ms of busy work every 97 ms, as in Ison's thread replay -------------------------------
function startLoad() {
  return setInterval(() => timed("busy", () => { const until = performance.now() + BUSY_MS; while (performance.now() < until) { /* busy page */ } }), PERIOD_MS);
}

// ---- the editor ---------------------------------------------------------------------------------------------------
function createEditor(element, onUpdate) {
  return new Editor({
    element, extensions: [StarterKit, RecordField, MedicationBlock], content: prescriptionDocument(),
    editorProps: { attributes: { class: "prescription-document prescription-pad", role: "textbox", "aria-label": "Prescription document", spellcheck: "false" } },
    onUpdate,
  });
}

/** The paper: React never re-renders it; ProseMirror owns its DOM. */
const Paper = memo(function Paper({ mount }) {
  const host = useRef(null);
  useLayoutEffect(() => mount(host.current), [mount]);
  return <div ref={host} />;
});

/** usePaperFit: whole-percent fit of the sheet into the scroller, floored as MedDesk floors it. */
function usePaperFit(scroller) {
  const [fit, setFit] = useState(100);
  useLayoutEffect(() => {
    const measure = () => {
      const frame = scroller.current; if (!frame) return;
      const style = getComputedStyle(frame);
      const room = frame.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const floor = innerWidth >= 1024 ? ZOOM_LAPTOP_MIN : ZOOM_MIN;
      setFit(Math.max(floor, Math.min(100, Math.floor(room / A4_WIDTH * 100))));
    };
    measure();
    addEventListener("resize", measure);
    return () => removeEventListener("resize", measure);
  }, [scroller]);
  return fit;
}

// ---- the workspace: the React tree the state lift re-renders (VisitWorkspace + Studio), non-memoised as there ------
function MedicineRow({ medicine }) {
  const fields = Object.fromEntries(medicine.content.map((field) => [field.attrs.field, documentText({ type: "paragraph", content: field.content })]));
  return (
    <li className="row">
      <span className="badge">{medicine.attrs.id}</span>
      <span className="name">{fields.name}</span>
      <span>{fields.dose}</span><span>{fields.frequency}</span><span>{fields.meal}</span><span>{fields.duration}</span>
      <button type="button" tabIndex={-1}>Edit</button><button type="button" tabIndex={-1}>Stop</button>
    </li>
  );
}
function ChartRow({ index, words }) {
  return (
    <div className="chart-row">
      <span className="dot" /><span>Encounter {index + 1}</span><span>{(index * 7) % 31 + 1} Oct</span>
      <span className="muted">{words % (index + 3)} notes</span><button type="button" tabIndex={-1}>Open</button>
    </div>
  );
}
function Tools({ document, studio }) {
  const started = performance.now();
  useLayoutEffect(() => { trace.render.push([started, performance.now()]); });
  const medicines = document.content.filter((node) => node.type === "medicationBlock");
  const sections = document.content.filter((node) => node.type === "heading").map((node) => documentText(node));
  return (
    <aside className="tools">
      <h4>Studio</h4>
      <p>{studio.words} words · {studio.medicine?.label ?? "no medicine"} · sections {sections.join(" / ")}</p>
      <p className="muted">Investigations: {studio.investigations.slice(0, 80)}</p>
      <p className="muted">Nutrition: {studio.nutrition.slice(0, 80)}</p>
      <ol className="medicines">{medicines.map((medicine) => <MedicineRow key={medicine.attrs.id} medicine={medicine} />)}</ol>
      <div className="chart">{Array.from({ length: TREE }, (_, index) => <ChartRow key={index} index={index} words={studio.words} />)}</div>
    </aside>
  );
}

const INITIAL_STUDIO = { generation: 0, words: 0, medicine: null, investigations: "", nutrition: "" };

function Workspace() {
  const scroller = useRef(null);
  const [editor, setEditor] = useState(null);
  // VisitWorkspace's draft: the document lifted out of the editor (DocumentStudio's update(applyDocument(...))).
  const [draft, setDraft] = useState(() => normalize(prescriptionDocument()));
  const latestDraft = useRef(draft); latestDraft.current = draft;
  const range = useRef(null);
  const fit = usePaperFit(scroller);
  useEditorTimings(scroller, ".prescription-document");

  // One snapshot per document node, as useRichDocumentEditor's readSnapshot and createPrescriptionSnapshotReader hold.
  const held = useRef({ node: null, document: null, index: null, studio: null, generation: 0 });
  const read = (instance) => {
    const h = held.current;
    if (h.node !== instance.state.doc) {
      h.node = instance.state.doc; h.document = normalized(instance.getJSON()); h.index = null; h.studio = null; h.generation += 1;
    }
    return h;
  };

  const [mount] = useState(() => (element) => {
    if (!element || element.firstChild) return;
    const instance = createEditor(element, ({ editor: e, transaction }) => {
      if (ARM !== "baseline" || !transaction.docChanged) return;
      timed("derived", () => {
        const snapshot = read(e);
        setDraft(snapshot.document);  // onChange(document): the React state lift, synchronous priority (a discrete event)
        snapshot.index ??= heavy(() => textIndex(e.schema, snapshot.document));  // reportRange
        range.current = reportRange(snapshot.index, e.state.selection);
      });
    });
    window.__editor = instance;
    setEditor(instance);
  });

  // baseline: useEditorState({ editor, selector }) - the selector reads the snapshot and walks, every transaction.
  const subscribe = (listener) => {
    if (ARM !== "baseline" || !editor) return () => {};
    editor.on("transaction", listener);
    return () => editor.off("transaction", listener);
  };
  const selected = useRef(INITIAL_STUDIO);
  const baselineStudio = useSyncExternalStore(subscribe, () => {
    if (ARM !== "baseline" || !editor) return INITIAL_STUDIO;
    return timed("derived", () => {
    const snapshot = read(editor);
    snapshot.studio ??= heavy(() => prescriptionSnapshot(editor.state.doc, snapshot.document, snapshot.generation));
    const next = studioState(editor.state, snapshot.studio);
    if (!deepEqual(selected.current, next)) selected.current = next;
    return selected.current;
    });
  });

  // kalam: the same work as derived subscribers, after the paint.
  const kalam = useKalam(ARM === "kalam" ? editor : null, { normalize: normalized });
  useEffect(() => {
    if (!kalam || !editor) return;
    const lift = kalam.subscribe("derived", (snapshot) => timed("derived", () => { const document = snapshot.json; startTransition(() => setDraft(document)); }));
    const dictation = kalam.subscribe("derived", (snapshot) => timed("derived", () => {
      range.current = reportRange(snapshot.memo("text-index", (s) => heavy(() => textIndex(editor.schema, s.json))), snapshot.selection);
    }), { selection: true });
    return () => { lift(); dictation(); };
  }, [kalam, editor]);
  const kalamStudio = useKalamValue(kalam, (snapshot) => timed("derived", () => studioState(editor.state,
    snapshot.memo("studio", (s) => heavy(() => prescriptionSnapshot(s.doc, s.json, s.revision))))), { initial: INITIAL_STUDIO, equal: deepEqual, selection: true });
  const studio = ARM === "baseline" ? baselineStudio : kalamStudio;

  // Save (Ctrl+S): flush first in the Kalam arm, so the save carries the last keystroke; measured as timeEditorSave.
  useEffect(() => {
    if (!editor) return;
    const save = async (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      const timing = startEditorTiming("prescription", "save");
      let document;
      if (ARM === "kalam") document = kalam.flush().json;
      else if (ARM === "baseline") document = latestDraft.current;
      else document = normalized(editor.getJSON());
      const body = JSON.stringify(document);
      await new Promise((resolve) => setTimeout(resolve, SERVER_MS));  // the server's round trip
      timing.finish("acknowledged");
      window.__saved = body;
    };
    addEventListener("keydown", save, true);
    return () => removeEventListener("keydown", save, true);
  }, [editor, kalam]);

  useEffect(() => {
    if (!editor || (ARM === "kalam" && !kalam)) return;
    const timer = LOAD ? startLoad() : undefined;
    const json = editor.getJSON();
    window.__harness = { ready: true, arm: ARM, fit: FIT, zoom: fit, load: LOAD && `${BUSY_MS} ms every ${PERIOD_MS} ms`, tree: TREE, work: WORK,
      characters: documentText(json).length, medicines: MEDICINES, stopLoad: () => clearInterval(timer) };
    return () => clearInterval(timer);
  }, [editor, kalam, fit]);

  const scale = fit / 100;
  const sheetStyle = FIT === "transform"
    ? { transform: `scale(${scale})`, transformOrigin: "top left" }
    : { zoom: `${fit}%` };
  const frameStyle = FIT === "transform" ? { width: A4_WIDTH * scale, height: A4_HEIGHT * scale } : undefined;
  return (
    <div className="shell">
      <nav className="rail">{["Today", "Visit", "Notes", "Docs", "Chat"].map((item) => <span key={item}>{item[0]}</span>)}</nav>
      <main className="paper-scroller" ref={scroller}>
        <div className="sheet-frame" style={frameStyle}>
          <div className="sheet" style={sheetStyle}><Paper mount={mount} /></div>
        </div>
      </main>
      <Tools document={draft} studio={studio} />
    </div>
  );
}

createRoot(document.getElementById("root")).render(<Workspace />);
