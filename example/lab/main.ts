/**
 * The Late Edition: a TipTap editor on the left, three real presses on the right. With Kalam, the presses run after the
 * keystroke has been painted. Without it, they run inside the keystroke, as a plain transaction listener would.
 */
import { Editor } from "@tiptap/core";
import { Document } from "@tiptap/extension-document";
import { StarterKit } from "@tiptap/starter-kit";
import { createKalam, type Kalam } from "../../dist/index.js";
import { EDITIONS, forgetWidths, runPress, storyOf, type Story } from "./press.js";
import { HEADLINE, LATE_COPY, PARAGRAPHS } from "./story.js";
import { drawTape, summarise, type KeyMark } from "./tape.js";

interface Copy {
  readonly blocks: readonly string[];
}

interface LastKey {
  readonly at: number;
  painted: number;
  pressFrom: number;
  pressTo: number;
}

const TABLOID = 1;
const TYPIST_MS = 80;
const MARKS_KEPT = 400;

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

const canvases = ["broadsheet", "tabloid", "pocket"].map((id) => byId<HTMLCanvasElement>(id));
const tape = byId<HTMLCanvasElement>("tape");
const verdict = byId("verdict");
const quiet = byId<HTMLInputElement>("quiet");
const deadline = byId<HTMLInputElement>("deadline");
const jamButton = byId<HTMLButtonElement>("jam");
const raceButton = byId<HTMLButtonElement>("race");
const modes = [...document.querySelectorAll<HTMLInputElement>('input[name="mode"]')];

const marks: KeyMark[] = [];
let kalam: Kalam<Copy> | undefined;
let detach = (): void => undefined;
let usingKalam = true;
let jammed = false;
let keyDownAt: number | undefined;
let last: LastKey | undefined;
let keyCount = 0;
let runCount = 0;
let textOnPage = "";

// ---- The document ------------------------------------------------------------------------------------------------

function textOf(node: unknown): string {
  const { text, content } = node as { text?: string; content?: unknown[] };
  return text ?? (content ?? []).map(textOf).join("");
}

/** Reads ProseMirror JSON as plain blocks of text: the one read every edition shares. */
function copyOf(raw: unknown): Copy {
  return { blocks: ((raw as { content?: unknown[] } | undefined)?.content ?? []).map(textOf) };
}

const opening = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: HEADLINE }] },
    ...PARAGRAPHS.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
  ],
};

const editor = new Editor({
  element: byId("copy"),
  extensions: [
    Document.extend({ content: "heading paragraph+" }),
    StarterKit.configure({ document: false, heading: { levels: [1] }, trailingNode: false, link: false }),
  ],
  content: opening,
  editorProps: {
    attributes: { "aria-label": "Your copy", role: "textbox", "aria-multiline": "true", spellcheck: "false" },
    handleDOMEvents: {
      keydown: (_view, event) => {
        keyDownAt = event.timeStamp;
        return false;
      },
    },
  },
});

// ---- Measuring a keystroke ---------------------------------------------------------------------------------------

/** Calls `run` once the browser has painted the next frame. */
function afterPaint(run: () => void): void {
  requestAnimationFrame(() => {
    const channel = new MessageChannel();
    channel.port1.onmessage = run;
    channel.port2.postMessage(undefined);
  });
}

editor.on("transaction", ({ transaction }) => {
  if (!transaction.docChanged) return;
  const at = keyDownAt ?? performance.now();
  keyDownAt = undefined;
  const key: LastKey = { at, painted: 0, pressFrom: 0, pressTo: 0 };
  const mark: KeyMark = { wait: 0, kalam: usingKalam, press: 0, flushed: false };
  last = key;
  keyCount += 1;
  marks.push(mark);
  if (marks.length > MARKS_KEPT) marks.shift();
  afterPaint(() => {
    key.painted = performance.now();
    mark.wait = key.painted - at;
    drawTape(tape, marks);
    drawTrace();
  });
});

// ---- The presses -------------------------------------------------------------------------------------------------

function printEdition(index: number, story: Story): void {
  const plan = EDITIONS[index];
  const canvas = canvases[index];
  if (!plan || !canvas) return;
  if (index === TABLOID && jammed) throw new Error("Paper jam on the tabloid press");
  const run = runPress(canvas, plan, story);
  byId(`note-${index}`).textContent = run.fits
    ? `${run.size.toFixed(2)} px type, ${run.sizesTried} sizes tried`
    : "Too long for this page, even at the smallest size";
  textOnPage = story.text;
}

function pressRan(from: number, flushed: boolean): void {
  const to = performance.now();
  runCount += 1;
  const mark = marks.at(-1);
  if (mark) {
    mark.press += to - from;
    mark.flushed ||= flushed;
  }
  if (last) {
    last.pressFrom ||= from;
    last.pressTo = to;
  }
  byId("count").textContent = `${keyCount} keystrokes, ${runCount} press runs`;
  drawTape(tape, marks);
  drawTrace();
}

/** With Kalam: each edition subscribes by itself, and all three read one snapshot and one memo. */
function attachKalam(): () => void {
  const desk = createKalam<Copy>(editor, {
    quietMs: Number(quiet.value),
    deadlineMs: Number(deadline.value),
    normalize: copyOf,
    onFailure: ({ phase, error }) =>
      report(
        `onFailure reported “${(error as Error).message}” (${phase}). The broadsheet and the pocket edition still printed.`,
      ),
  });
  EDITIONS.forEach((_plan, index) => {
    desk.subscribe("derived", (snapshot, delivery) => {
      // Kalam may let a key in between two presses, so each one is timed by itself.
      const from = performance.now();
      try {
        printEdition(
          index,
          snapshot.memo("story", ({ json }) => storyOf(json.blocks)),
        );
      } finally {
        pressRan(from, delivery.flushed);
      }
    });
  });
  kalam = desk;
  return () => {
    desk.destroy();
    kalam = undefined;
  };
}

/** Without Kalam: the same three presses, inside every transaction. */
function attachPlainListener(): () => void {
  const listener = ({ transaction }: { transaction: { docChanged: boolean } }): void => {
    if (!transaction.docChanged) return;
    const from = performance.now();
    try {
      EDITIONS.forEach((_plan, index) => printEdition(index, storyOf(copyOf(editor.getJSON()).blocks)));
    } catch (error) {
      report(`“${(error as Error).message}” was thrown inside the keystroke, and the pocket edition never printed.`);
    }
    pressRan(from, false);
  };
  editor.on("transaction", listener);
  return () => {
    editor.off("transaction", listener);
  };
}

function connect(): void {
  detach();
  detach = usingKalam ? attachKalam() : attachPlainListener();
  for (const mode of modes) mode.checked = (mode.value === "kalam") === usingKalam;
  document.body.dataset.mode = usingKalam ? "kalam" : "plain";
  byId("code").textContent = usingKalam ? kalamCode() : plainCode();
}

function printAll(): void {
  const story = storyOf(copyOf(editor.getJSON()).blocks);
  EDITIONS.forEach((_plan, index) => {
    if (index !== TABLOID || !jammed) printEdition(index, story);
  });
}

// ---- Reading the result ------------------------------------------------------------------------------------------

function report(text: string): void {
  byId("wire").textContent = text;
}

function segment(kind: string, from: number, to: number, span: number): HTMLElement {
  const bar = document.createElement("div");
  bar.className = `span ${kind}`;
  bar.style.left = `${(from / span) * 100}%`;
  bar.style.width = `${Math.max(0.4, ((to - from) / span) * 100)}%`;
  bar.textContent = kind === "paint" ? "letter" : "presses";
  return bar;
}

function traceSentence(painted: number, from: number, to: number): string {
  const shown = `The letter was on screen after ${painted.toFixed(0)} ms.`;
  if (to <= 0) return `${shown} The presses are waiting for a pause.`;
  const ran = `${(to - from).toFixed(0)} ms`;
  if (from >= painted)
    return `${shown} The presses started ${(from - painted).toFixed(0)} ms later and ran for ${ran}.`;
  return `The presses ran first, for ${ran}. The letter had to wait for them: ${painted.toFixed(0)} ms.`;
}

/** The last keystroke to scale: when the letter appeared, and when the presses ran. */
function drawTrace(): void {
  if (!last?.painted) return;
  const painted = last.painted - last.at;
  const from = last.pressFrom - last.at;
  const to = last.pressTo > 0 ? last.pressTo - last.at : 0;
  const span = Math.max(painted, to, 120) * 1.04;
  const bars = [segment("paint", 0, painted, span)];
  if (to > 0) bars.push(segment("press", from, to, span));
  byId("trace").replaceChildren(...bars);
  byId("trace-text").textContent = traceSentence(painted, from, to);
}

// ---- Filing: flush() ---------------------------------------------------------------------------------------------

function ending(text: string): string {
  const tail = text.trimEnd().slice(-34);
  return `“…${tail.slice(tail.indexOf(" ") + 1)}”`;
}

function file(): void {
  if (!kalam) {
    report("Filed. Without Kalam the page is always up to date, because every keystroke waited for it.");
    return;
  }
  const behind = kalam.pending();
  const before = textOnPage;
  const from = performance.now();
  kalam.flush();
  const took = performance.now() - from;
  report(
    behind
      ? `Filed with your last keystroke. The page had only got to ${ending(before)}, so flush() ran the presses first, in ${took.toFixed(0)} ms.`
      : "Filed. The presses had caught up, so flush() had nothing to run. Press Ctrl+Enter in mid-sentence to catch them behind.",
  );
}

// ---- The typist --------------------------------------------------------------------------------------------------

function sleepUntil(at: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, at - performance.now())));
}

/** Types the late copy at a steady pace. A letter's wait counts from when it was due, as it would for a person. */
async function typeLateCopy(): Promise<KeyMark[]> {
  editor.commands.setContent(opening);
  await sleepUntil(performance.now() + 500);
  const typed: KeyMark[] = [];
  const start = performance.now();
  for (const [index, letter] of [...LATE_COPY].entries()) {
    const due = start + index * TYPIST_MS;
    await sleepUntil(due);
    keyDownAt = due;
    const { tr, doc } = editor.state;
    editor.view.dispatch(tr.insertText(letter, doc.content.size - 1));
    const mark = marks.at(-1);
    if (mark) typed.push(mark);
  }
  await sleepUntil(performance.now() + 400);
  return typed;
}

async function race(): Promise<void> {
  const before = usingKalam;
  raceButton.disabled = true;
  marks.length = 0;
  editor.setEditable(false);
  try {
    usingKalam = false;
    connect();
    verdict.textContent = "First without Kalam: three editions are set inside every keystroke.";
    const plain = summarise(await typeLateCopy());
    usingKalam = true;
    connect();
    verdict.textContent = "Now with Kalam: the same letters and the same presses, after the paint.";
    const timed = summarise(await typeLateCopy());
    verdict.textContent =
      `On this machine a letter typically took ${plain.median.toFixed(0)} ms to appear without Kalam and ` +
      `${timed.median.toFixed(0)} ms with it. The slowest took ${plain.worst.toFixed(0)} and ${timed.worst.toFixed(0)} ms. ` +
      `Of ${LATE_COPY.length} letters, ${plain.late} were later than 50 ms without Kalam, and ${timed.late} with it.`;
  } finally {
    usingKalam = before;
    connect();
    editor.setEditable(true);
    raceButton.disabled = false;
  }
}

// ---- The code on show --------------------------------------------------------------------------------------------

function kalamCode(): string {
  return `const kalam = createKalam(editor, {
  quietMs: ${quiet.value},
  deadlineMs: ${deadline.value},
  normalize: copyOf,
  onFailure: ({ phase, error }) => report(phase, error),
});

for (const edition of [broadsheet, tabloid, pocket]) {
  kalam.subscribe("derived", (snapshot) => {
    // Measured once per revision, whichever edition asks first.
    const story = snapshot.memo("story", ({ json }) => storyOf(json.blocks));
    edition.print(story);
  });
}

// Filing: the presses catch up before the copy leaves.
const { json } = kalam.flush();
send(json);`;
}

function plainCode(): string {
  return `editor.on("transaction", ({ transaction }) => {
  if (!transaction.docChanged) return;

  for (const edition of [broadsheet, tabloid, pocket]) {
    // Three reads of the document and three measurements, and
    // the letter cannot be painted until all of it is done.
    edition.print(storyOf(copyOf(editor.getJSON()).blocks));
  }
});`;
}

// ---- Wiring ------------------------------------------------------------------------------------------------------

for (const mode of modes) {
  mode.addEventListener("change", () => {
    usingKalam = mode.value === "kalam";
    connect();
  });
}
for (const slider of [quiet, deadline]) {
  slider.addEventListener("input", () => {
    byId(`${slider.id}-out`).textContent = `${slider.value} ms`;
  });
  slider.addEventListener("change", connect);
}
jamButton.addEventListener("click", () => {
  jammed = !jammed;
  jamButton.textContent = jammed ? "Clear the jam" : "Jam the tabloid press";
  jamButton.setAttribute("aria-pressed", String(jammed));
  byId("tabloid-frame").dataset.jammed = String(jammed);
  if (!jammed) printAll();
  report(jammed ? "The tabloid press will throw on its next run. Type something." : "Cleared. All three are running.");
});
byId("file").addEventListener("click", file);
raceButton.addEventListener("click", () => void race());
document.addEventListener(
  "keydown",
  (event) => {
    if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    event.stopPropagation();
    file();
  },
  true,
);
window.addEventListener("resize", () => drawTape(tape, marks));

connect();
printAll();
drawTape(tape, marks);
const faces = ['16px "League Gothic"', "16px Newsreader", "600 16px Newsreader", "italic 16px Newsreader"];
void Promise.all(faces.map((face) => document.fonts.load(face))).then(() => {
  forgetWidths();
  printAll();
  drawTape(tape, marks);
});
