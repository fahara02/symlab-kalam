import {
  createDraftStore,
  createKalam,
  type Delivery,
  type DraftStore,
  type EditorLike,
  type Kalam,
  type KalamOptions,
  type Snapshot,
} from "../../dist/index.js";

interface DemoDoc {
  readonly id: number;
  readonly text: string;
}

interface DemoJson {
  readonly text: string;
}

interface DocStats {
  readonly words: number;
  readonly chars: number;
  readonly lines: number;
}

interface TransactionProps {
  readonly transaction: { readonly docChanged: boolean };
}

interface TimelineEvent {
  readonly at: number;
  readonly kind: "edit" | "paint" | "derived" | "flush";
}

const INITIAL_TEXT =
  "Customer reports three days of dry cough and mild fever.\nNo chest pain or breathlessness. Appetite fair.\nPlan: hydration, review after 48 hours.";
const DEMO_TEXT =
  "Customer reports three days of dry cough and mild fever.\nNo chest pain, breathlessness or hemoptysis.\nAppetite fair; sleep mildly disturbed.\nPlan: hydration, paracetamol as needed, review in 48 hours.";

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

class DemoEditor implements EditorLike {
  state: { doc: DemoDoc; selection: { from: number; to: number } };
  reads = 0;
  private readonly listeners = new Set<(props: TransactionProps) => void>();

  constructor(initialText: string) {
    this.state = {
      doc: { id: 0, text: initialText },
      selection: { from: initialText.length, to: initialText.length },
    };
  }

  on(_event: "transaction", listener: (props: TransactionProps) => void): unknown {
    this.listeners.add(listener);
    return listener;
  }

  off(_event: "transaction", listener: (props: TransactionProps) => void): unknown {
    this.listeners.delete(listener);
    return listener;
  }

  getJSON(): unknown {
    this.reads += 1;
    return { text: this.state.doc.text };
  }

  update(text: string, from: number, to: number, docChanged: boolean): void {
    if (docChanged) {
      this.state = {
        doc: { id: this.state.doc.id + 1, text },
        selection: { from, to },
      };
    } else {
      this.state = { ...this.state, selection: { from, to } };
    }
    for (const listener of [...this.listeners]) listener({ transaction: { docChanged } });
  }

  updateSelection(from: number, to: number): void {
    this.state = { ...this.state, selection: { from, to } };
  }
}

function normalizeDoc(raw: unknown): DemoJson {
  if (typeof raw === "object" && raw !== null && "text" in raw) {
    const text = (raw as { text?: unknown }).text;
    if (typeof text === "string") return { text };
  }
  return { text: "" };
}

function computeStats(text: string, weight: number): DocStats {
  const trimmed = text.trim();
  const words = trimmed ? trimmed.split(/\s+/).length : 0;
  const chars = text.length;
  const lines = text ? text.split("\n").length : 0;
  // Simulate a heavier document index when the reader raises "Derived weight".
  let checksum = 0;
  const passes = Math.max(1, weight) * 220;
  for (let pass = 0; pass < passes; pass++) {
    for (let index = 0; index < text.length; index++)
      checksum = (checksum + text.charCodeAt(index) * (index + 1)) % 1_000_003;
  }
  if (checksum < 0) throw new Error("unreachable");
  return { words, chars, lines };
}

const textarea = byId<HTMLTextAreaElement>("editor");
const demoButton = byId<HTMLButtonElement>("demo-btn");
const flushButton = byId<HTMLButtonElement>("flush-btn");
const clearButton = byId<HTMLButtonElement>("clear-btn");
const quietSlider = byId<HTMLInputElement>("quiet-slider");
const deadlineSlider = byId<HTMLInputElement>("deadline-slider");
const weightSlider = byId<HTMLInputElement>("weight-slider");
const quietOutput = byId<HTMLOutputElement>("quiet-output");
const deadlineOutput = byId<HTMLOutputElement>("deadline-output");
const weightOutput = byId<HTMLOutputElement>("weight-output");
const statusPill = byId<HTMLSpanElement>("status-pill");
const saveNote = byId<HTMLSpanElement>("save-note");
const paperCount = byId<HTMLSpanElement>("paper-count");
const liveCode = byId<HTMLPreElement>("live-code");
const copyButton = byId<HTMLButtonElement>("copy-code");
const eventLog = byId<HTMLOListElement>("event-log");
const timeline = byId<HTMLCanvasElement>("timeline");
const explanation = byId<HTMLElement>("explanation");

const refs = {
  explainTitle: byId<HTMLHeadingElement>("explain-title"),
  explainBody: byId<HTMLParagraphElement>("explain-body"),
  factEvent: byId<HTMLElement>("fact-event"),
  factRevision: byId<HTMLElement>("fact-revision"),
  factWords: byId<HTMLElement>("fact-words"),
  factDelivery: byId<HTMLElement>("fact-delivery"),
  statEdits: byId<HTMLElement>("stat-edits"),
  statPaint: byId<HTMLElement>("stat-paint"),
  statDerived: byId<HTMLElement>("stat-derived"),
  statCoalesced: byId<HTMLElement>("stat-coalesced"),
  statLatency: byId<HTMLElement>("stat-latency"),
  statFlush: byId<HTMLElement>("stat-flush"),
  snapRevision: byId<HTMLElement>("snap-revision"),
  snapWords: byId<HTMLElement>("snap-words"),
  snapChars: byId<HTMLElement>("snap-chars"),
  snapLines: byId<HTMLElement>("snap-lines"),
  snapReads: byId<HTMLElement>("snap-reads"),
  snapMemos: byId<HTMLElement>("snap-memos"),
  snapshotNote: byId<HTMLParagraphElement>("snapshot-note"),
  draftText: byId<HTMLParagraphElement>("draft-text"),
  draftCount: byId<HTMLElement>("draft-count"),
  editorCount: byId<HTMLElement>("editor-count"),
  draftState: byId<HTMLElement>("draft-state"),
};

const editor = new DemoEditor(INITIAL_TEXT);
let kalam: Kalam<DemoJson> | undefined;
let draft: DraftStore<string> | undefined;
let cleanups: (() => void)[] = [];

let quietMs = 50;
let deadlineMs = 150;
let weight = 1;
let edits = 0;
let paintCalls = 0;
let derivedRuns = 0;
let sharedMemoCalls = 0;
let memoComputes = 0;
let lastEditAt = 0;
let lastLatency = 0;
let lastFlushMs: number | undefined;
let typing = false;
const timelineEvents: TimelineEvent[] = [];

function setPill(text: string, state: string): void {
  statusPill.textContent = text;
  statusPill.dataset.state = state;
}

function setExplanation(tone: string, title: string, body: string): void {
  explanation.dataset.tone = tone;
  refs.explainTitle.textContent = title;
  refs.explainBody.textContent = body;
}

function setFacts(event: string, revision: string, words: string, delivery: string): void {
  refs.factEvent.textContent = event;
  refs.factRevision.textContent = revision;
  refs.factWords.textContent = words;
  refs.factDelivery.textContent = delivery;
}

function logEvent(kind: string, text: string): void {
  const empty = eventLog.querySelector(".log-empty");
  if (empty) empty.remove();
  const item = document.createElement("li");
  item.className = "log-item";
  item.dataset.kind = kind;
  const time = document.createElement("span");
  time.className = "log-time";
  time.textContent = `${Math.round(performance.now())} ms`;
  const label = document.createElement("span");
  label.className = "log-kind";
  label.textContent = kind;
  const body = document.createElement("span");
  body.textContent = text;
  item.append(time, label, body);
  eventLog.prepend(item);
  while (eventLog.children.length > 90) eventLog.lastElementChild?.remove();
}

function recordTimeline(kind: TimelineEvent["kind"]): void {
  timelineEvents.push({ at: performance.now(), kind });
  if (timelineEvents.length > 320) timelineEvents.splice(0, timelineEvents.length - 320);
  drawTimeline();
}

function drawTimeline(): void {
  const width = Math.max(320, Math.round(timeline.getBoundingClientRect().width || 1080));
  const height = 150;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  if (timeline.width !== Math.round(width * ratio) || timeline.height !== Math.round(height * ratio)) {
    timeline.width = Math.round(width * ratio);
    timeline.height = Math.round(height * ratio);
  }
  const context = timeline.getContext("2d");
  if (!context) return;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  const left = 64;
  const right = width - 14;
  const usable = Math.max(10, right - left);
  const now = performance.now();
  const windowMs = 2500;
  const rows: { kind: TimelineEvent["kind"]; label: string; y: number; color: string }[] = [
    { kind: "edit", label: "edit", y: 30, color: "#7b8fa8" },
    { kind: "paint", label: "paint", y: 60, color: "#07b3d7" },
    { kind: "derived", label: "derived", y: 90, color: "#0b9a6d" },
    { kind: "flush", label: "flush", y: 120, color: "#c67a0a" },
  ];
  context.font = '10px ui-monospace, "Cascadia Code", monospace';
  context.textBaseline = "middle";
  for (const row of rows) {
    context.strokeStyle = "rgba(15, 47, 86, 0.08)";
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(left, row.y);
    context.lineTo(right, row.y);
    context.stroke();
    context.fillStyle = "#607086";
    context.fillText(row.label, 12, row.y);
  }
  for (let tick = 0; tick <= 5; tick++) {
    const x = left + (tick / 5) * usable;
    context.strokeStyle = "rgba(15, 47, 86, 0.05)";
    context.beginPath();
    context.moveTo(x, 18);
    context.lineTo(x, 132);
    context.stroke();
    context.fillStyle = "#8a9aad";
    context.fillText(tick === 5 ? "now" : `-${(((5 - tick) / 5) * 2.5).toFixed(1)}s`, x - 10, 142);
  }
  for (const event of timelineEvents) {
    const age = now - event.at;
    if (age > windowMs) continue;
    const row = rows.find((candidate) => candidate.kind === event.kind);
    if (!row) continue;
    const x = left + ((event.at - (now - windowMs)) / windowMs) * usable;
    context.fillStyle = row.color;
    context.beginPath();
    context.arc(x, row.y, event.kind === "derived" || event.kind === "flush" ? 4.5 : 3, 0, Math.PI * 2);
    context.fill();
  }
}

function updateStats(): void {
  refs.statEdits.textContent = String(edits);
  refs.statPaint.textContent = String(paintCalls);
  refs.statDerived.textContent = String(derivedRuns);
  refs.statCoalesced.textContent = String(Math.max(0, edits - derivedRuns));
  refs.statLatency.textContent = lastLatency ? `${lastLatency.toFixed(1)} ms` : "—";
  refs.statFlush.textContent = lastFlushMs === undefined ? "—" : `${lastFlushMs.toFixed(2)} ms`;
}

function updatePaperCounts(): void {
  const text = editor.state.doc.text;
  paperCount.textContent = `${text.length} characters · ${editor.state.doc.id} document revisions`;
  refs.editorCount.textContent = String(text.length);
}

function renderSnapshot(snapshot: Snapshot<DemoJson>, stats: DocStats, delivery?: Delivery): void {
  refs.snapRevision.textContent = String(snapshot.revision);
  refs.snapWords.textContent = String(stats.words);
  refs.snapChars.textContent = String(stats.chars);
  refs.snapLines.textContent = String(stats.lines);
  refs.snapReads.textContent = String(editor.reads);
  refs.snapMemos.textContent = String(memoComputes);
  refs.snapshotNote.textContent = `Frozen: snapshot=${Object.isFrozen(snapshot)} · selection=${Object.isFrozen(snapshot.selection)} · json=${Object.isFrozen(snapshot.json)} · memo=${Object.isFrozen(stats)} · shared by 2 subscribers${delivery ? ` · delivery=${delivery.flushed ? "flush" : "scheduled"}` : ""}.`;
}

function renderDraft(value: string, delivery?: Delivery): void {
  refs.draftText.textContent = value || "(empty)";
  refs.draftCount.textContent = String(value.length);
  refs.draftState.textContent = delivery ? (delivery.flushed ? "urgent (flush)" : "scheduled (transition)") : "urgent";
}

function updateLiveCode(): void {
  liveCode.textContent = `import { createDraftStore, createKalam } from "@fhr-den/symlab-kalam";

const kalam = createKalam(editor, {
  quietMs: ${quietMs},      // settle after a quiet gap
  deadlineMs: ${deadlineMs},   // but never wait longer than this
  normalize: (raw) => ({ text: String(raw.text) }),
  onFailure: (failure) => console.error(failure.phase, failure.error),
});

const draft = createDraftStore({ initial: "draft text" });
draft.bind(kalam, (_current, snapshot) => snapshot.json.text);

const stop = kalam.subscribe("derived", (snapshot, delivery) => {
  const stats = snapshot.memo("doc-stats", ({ json }) => countWords(json.text));
  render(snapshot.revision, stats, delivery);
});

// Save, sign, pick or navigate: settle both lanes first.
const snapshot = kalam.flush();
const textToSave = draft.get();`;
}

function onPaint(transaction: { readonly docChanged: boolean }): void {
  paintCalls += 1;
  if (transaction.docChanged) {
    recordTimeline("paint");
    logEvent("paint", `sync paint lane ran · ${editor.state.doc.text.length} chars visible`);
  }
  updateStats();
  updatePaperCounts();
}

function onDerived(snapshot: Snapshot<DemoJson>, delivery: Delivery): void {
  derivedRuns += 1;
  const stats = snapshot.memo("doc-stats", () => {
    memoComputes += 1;
    return computeStats(snapshot.json.text, weight);
  });
  const latency = lastEditAt ? Math.max(0, performance.now() - lastEditAt) : 0;
  if (latency) lastLatency = latency;
  updateStats();
  renderSnapshot(snapshot, stats, delivery);
  recordTimeline("derived");
  logEvent(
    "derived",
    `revision ${snapshot.revision} · ${stats.words} words · ${delivery.flushed ? "flush" : "scheduled"} · ${latency.toFixed(1)} ms after last edit`,
  );
  setPill("settled", "settled");
  setFacts(
    `derived revision ${snapshot.revision}`,
    String(snapshot.revision),
    String(stats.words),
    delivery.flushed ? "flush" : "scheduled",
  );
  setExplanation(
    "derived",
    delivery.flushed ? "Derived lane settled by flush" : "Derived lane updated after paint",
    `${stats.words} words and ${stats.chars} characters arrived from one frozen snapshot (revision ${snapshot.revision}). ` +
      `Both subscribers shared one memo computation, and the editor JSON was read once for this revision.`,
  );
}

function onSharedDerived(snapshot: Snapshot<DemoJson>): void {
  sharedMemoCalls += 1;
  const stats = snapshot.memo("doc-stats", () => {
    memoComputes += 1;
    return computeStats(snapshot.json.text, weight);
  });
  refs.snapshotNote.textContent = `Frozen snapshot · ${sharedMemoCalls} shared subscriber calls · ${memoComputes} memo compute${memoComputes === 1 ? "" : "s"} · ${stats.words} words.`;
}

function rebuildKalam(reason: string): void {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  kalam?.destroy();
  kalam = undefined;
  draft = undefined;
  const options: KalamOptions<DemoJson> = {
    quietMs,
    deadlineMs,
    normalize: normalizeDoc,
    onFailure(failure) {
      logEvent(
        "failure",
        `${failure.phase}: ${failure.phase === "scheduler" ? "scheduler" : "handled"} at revision ${failure.revision ?? 0}`,
      );
      setExplanation(
        "error",
        "A fault was contained",
        `${failure.phase} failure was reported through onFailure; the editor keeps working.`,
      );
    },
  };
  const active = createKalam<DemoJson>(editor, options);
  kalam = active;
  const store = createDraftStore({
    initial: editor.state.doc.text,
    onFailure(failure) {
      logEvent("failure", `store: ${failure.phase}`);
    },
  });
  draft = store;
  cleanups.push(store.bind(active, (_current, snapshot) => snapshot.json.text));
  cleanups.push(
    store.subscribe((value, delivery) => {
      renderDraft(value, delivery);
    }),
  );
  cleanups.push(active.subscribe("paint", onPaint));
  cleanups.push(active.subscribe("derived", onDerived));
  cleanups.push(active.subscribe("derived", onSharedDerived));
  const initialSnapshot = active.snapshot();
  const initialStats = computeStats(editor.state.doc.text, weight);
  renderSnapshot(initialSnapshot, initialStats);
  renderDraft(store.get());
  updatePaperCounts();
  updateLiveCode();
  if (reason) logEvent("options", reason);
}

function handleInput(): void {
  const text = textarea.value;
  const from = textarea.selectionStart ?? text.length;
  const to = textarea.selectionEnd ?? text.length;
  if (text === editor.state.doc.text) {
    editor.updateSelection(from, to);
    return;
  }
  edits += 1;
  lastEditAt = performance.now();
  recordTimeline("edit");
  logEvent("edit", `${text.length} chars · transaction #${edits}`);
  setPill("pending", "pending");
  setFacts(`edit transaction #${edits}`, String(editor.state.doc.id + 1), "waiting…", "pending");
  editor.update(text, from, to, true);
  updateStats();
  updatePaperCounts();
  setExplanation(
    "paint",
    "Keystroke painted first",
    "The transaction applied, the paint subscriber ran synchronously, and Kalam scheduled derived work for after the paint frame. It is waiting for the quiet gap or its deadline.",
  );
}

function resetSession(): void {
  edits = 0;
  paintCalls = 0;
  derivedRuns = 0;
  sharedMemoCalls = 0;
  memoComputes = 0;
  lastEditAt = 0;
  lastLatency = 0;
  lastFlushMs = undefined;
  timelineEvents.length = 0;
  eventLog.innerHTML = '<li class="log-empty">Events will appear here.</li>';
  saveNote.textContent = "No save yet.";
  updateStats();
  drawTimeline();
}

function clearDocument(): void {
  if (typing) return;
  if (textarea.value === "") return;
  textarea.value = "";
  textarea.selectionStart = 0;
  textarea.selectionEnd = 0;
  handleInput();
}

async function flushAndSave(): Promise<void> {
  if (!kalam || !draft) return;
  setPill("saving", "saving");
  const started = performance.now();
  const snapshot = kalam.flush();
  const savedText = draft.get();
  const elapsed = performance.now() - started;
  lastFlushMs = elapsed;
  const words = computeStats(savedText, 1).words;
  saveNote.textContent = `Saved revision ${snapshot.revision} · ${words} words · flush ${elapsed.toFixed(2)} ms`;
  logEvent("flush", `flush() + save · revision ${snapshot.revision} · ${words} words · ${elapsed.toFixed(2)} ms`);
  recordTimeline("flush");
  updateStats();
  setPill("settled", "settled");
  setFacts(`flush revision ${snapshot.revision}`, String(snapshot.revision), String(words), "flushed");
  setExplanation(
    "flush",
    "Save settled both lanes",
    `flush() delivered pending derived work synchronously, then flushed the bound draft store. The save read ${words} words (${savedText.length} chars) in ${elapsed.toFixed(2)} ms.`,
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runTypingDemo(): Promise<void> {
  if (typing) return;
  typing = true;
  demoButton.disabled = true;
  resetSession();
  textarea.value = "";
  editor.update("", 0, 0, true);
  updatePaperCounts();
  const chars = [...DEMO_TEXT];
  for (let index = 0; index < chars.length; index++) {
    const char = chars[index];
    if (char === undefined) continue;
    textarea.value = DEMO_TEXT.slice(0, index + 1);
    const end = textarea.value.length;
    textarea.selectionStart = end;
    textarea.selectionEnd = end;
    handleInput();
    if (char === "\n") await sleep(180);
    else await sleep(22 + ((index * 7) % 12));
  }
  typing = false;
  demoButton.disabled = false;
}

quietSlider.addEventListener("input", () => {
  quietMs = Number(quietSlider.value);
  quietOutput.textContent = `${quietMs} ms`;
  updateLiveCode();
});
quietSlider.addEventListener("change", () => rebuildKalam(`options: quietMs=${quietMs} ms`));
deadlineSlider.addEventListener("input", () => {
  deadlineMs = Number(deadlineSlider.value);
  deadlineOutput.textContent = `${deadlineMs} ms`;
  updateLiveCode();
});
deadlineSlider.addEventListener("change", () => rebuildKalam(`options: deadlineMs=${deadlineMs} ms`));
weightSlider.addEventListener("input", () => {
  weight = Number(weightSlider.value);
  weightOutput.textContent = `${weight}×`;
  updateLiveCode();
});
weightSlider.addEventListener("change", () => rebuildKalam(`options: derived weight=${weight}×`));
textarea.addEventListener("input", handleInput);
textarea.addEventListener("select", () => {
  editor.updateSelection(textarea.selectionStart ?? 0, textarea.selectionEnd ?? 0);
});
demoButton.addEventListener("click", () => void runTypingDemo());
flushButton.addEventListener("click", () => void flushAndSave());
clearButton.addEventListener("click", clearDocument);
copyButton.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(liveCode.textContent ?? "");
    copyButton.textContent = "Copied";
    setTimeout(() => {
      copyButton.textContent = "Copy";
    }, 1200);
  } catch {
    copyButton.textContent = "Select";
  }
});
window.addEventListener("resize", drawTimeline);
window.addEventListener("beforeunload", () => {
  for (const cleanup of cleanups) cleanup();
  kalam?.destroy();
});
setInterval(drawTimeline, 120);

textarea.value = INITIAL_TEXT;
quietOutput.textContent = `${quietMs} ms`;
deadlineOutput.textContent = `${deadlineMs} ms`;
weightOutput.textContent = `${weight}×`;
rebuildKalam("");
updateStats();
renderDraft(INITIAL_TEXT);
setPill("settled", "settled");
drawTimeline();
