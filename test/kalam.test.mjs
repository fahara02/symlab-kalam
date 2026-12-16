import assert from "node:assert/strict";
import { test } from "node:test";
import { Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { undo, redo, history } from "@tiptap/pm/history";
import { createDraftStore, createKalam, shareEqual } from "../dist/index.js";

const schema = new Schema({
  nodes: { doc: { content: "paragraph+" }, paragraph: { content: "text*", toDOM: () => ["p", 0] }, text: {} },
});

// A real ProseMirror editor without a DOM: real states and transactions; "paint" is the scheduler's frame.
function editorOf(text = "Rx") {
  const listeners = new Set();
  const doc = schema.node("doc", null, [schema.node("paragraph", null, text ? [schema.text(text)] : [])]);
  const editor = {
    state: EditorState.create({ doc, selection: TextSelection.atEnd(doc), plugins: [history()] }),
    reads: 0,
    on: (_event, listener) => listeners.add(listener),
    off: (_event, listener) => listeners.delete(listener),
    getJSON() {
      editor.reads += 1;
      return editor.state.doc.toJSON();
    },
    dispatch(transaction) {
      editor.state = editor.state.apply(transaction);
      for (const listener of [...listeners]) listener({ transaction });
    },
    type(chars) {
      for (const char of chars) editor.dispatch(editor.state.tr.insertText(char));
    },
    command(run) {
      run(editor.state, (transaction) => editor.dispatch(transaction));
    },
  };
  return editor;
}

// Virtual time: frames and timers run only when the test advances the clock.
function clock() {
  let now = 0,
    seq = 0;
  const frames = new Map(),
    timers = new Map(),
    log = [];
  return {
    log,
    scheduler: {
      now: () => now,
      frame: (run) => {
        const id = ++seq;
        frames.set(id, run);
        return () => frames.delete(id);
      },
      timeout: (run, ms) => {
        const id = ++seq;
        timers.set(id, { at: now + ms, run });
        return () => timers.delete(id);
      },
    },
    /** The browser paints: every waiting frame callback runs. */
    paint() {
      log.push("paint");
      const due = [...frames.values()];
      frames.clear();
      for (const run of due) run();
    },
    /** Time passes; timers due by then run in order. */
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const next = [...timers.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].run();
      }
      now = until;
    },
  };
}

const text = (snapshot) => snapshot.json.content[0].content?.map((node) => node.text).join("") ?? "";

test("derived work never runs before the keystroke's paint frame, even when its timers are long past", () => {
  const editor = editorOf(),
    time = clock();
  const kalam = createKalam(editor, { scheduler: time.scheduler });
  kalam.subscribe("derived", () => time.log.push("derived"));
  editor.type("a");
  time.advance(1000);
  assert.deepEqual(time.log, [], "no derived work before the paint, however long the frame takes under load");
  time.paint();
  assert.deepEqual(
    time.log,
    ["paint"],
    "never inside the frame callback: that runs before the browser paints the frame",
  );
  time.advance(0);
  assert.deepEqual(time.log, ["paint", "derived"], "a macrotask posted from the frame runs it");
});

test("after the paint, derived work waits the quiet gap so it lands between keystrokes", () => {
  const editor = editorOf(),
    time = clock(),
    seen = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler, quietMs: 50 });
  kalam.subscribe("derived", (snapshot) => seen.push(text(snapshot)));
  editor.type("a");
  time.paint();
  time.advance(49);
  assert.deepEqual(seen, []);
  time.advance(1);
  assert.deepEqual(seen, ["Rxa"]);
});

test("a fast burst coalesces into one call with the latest snapshot; a long burst still runs by the deadline", () => {
  const editor = editorOf(),
    time = clock(),
    seen = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler, quietMs: 50, deadlineMs: 150 });
  kalam.subscribe("derived", (snapshot) => seen.push(text(snapshot)));
  for (const char of "abc") {
    editor.type(char);
    time.paint();
    time.advance(30);
  }
  time.advance(50);
  assert.deepEqual(seen, ["Rxabc"], "one call, the last keystroke included");
  seen.length = 0;
  for (let i = 0; i < 10; i++) {
    editor.type("x");
    time.paint();
    time.advance(30);
  }
  assert.ok(seen.length >= 1, "typing without pause still updates derived state within the deadline");
  assert.ok(seen.length <= 3, `coalesced (${seen.length} calls for 10 keystrokes)`);
});

test("flush() carries the keystroke typed just before a save, and leaves nothing pending", () => {
  const editor = editorOf(),
    time = clock(),
    seen = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler });
  kalam.subscribe("derived", (snapshot) => seen.push(text(snapshot)));
  editor.type("Napa");
  assert.equal(kalam.pending(), true);
  const saved = kalam.flush();
  assert.equal(text(saved), "RxNapa", "the save reads the document with its last keystroke");
  assert.deepEqual(seen, ["RxNapa"], "subscribers settled before the save");
  assert.equal(kalam.pending(), false);
  time.paint();
  time.advance(1000);
  assert.deepEqual(seen, ["RxNapa"], "flush is idempotent: the cancelled timers do not run it again");
  assert.equal(text(kalam.flush()), "RxNapa");
});

test("nothing is lost: after any sequence, undo and redo included, the snapshot equals the document", () => {
  const editor = editorOf(""),
    time = clock();
  const kalam = createKalam(editor, { scheduler: time.scheduler });
  let last;
  kalam.subscribe("derived", (snapshot) => {
    last = snapshot;
  });
  editor.type("Tab. Napa 500");
  time.paint();
  time.advance(200);
  editor.command(undo);
  editor.type("Ace");
  editor.command(undo);
  editor.command(redo);
  time.paint();
  time.advance(200);
  assert.deepEqual(last.json, editor.state.doc.toJSON());
  assert.deepEqual(kalam.snapshot().json, editor.state.doc.toJSON());
});

test("one document read per settled document, however many subscribers and memo users", () => {
  const editor = editorOf(),
    time = clock();
  const kalam = createKalam(editor, { scheduler: time.scheduler });
  let words = 0;
  for (let i = 0; i < 5; i++)
    kalam.subscribe("derived", (snapshot) => {
      void snapshot.json;
      snapshot.memo("words", (s) => ((words += 1), text(s).split(/\s+/).length));
    });
  editor.reads = 0;
  editor.type("abc");
  time.paint();
  time.advance(200);
  assert.equal(editor.reads, 1, "one getJSON for five subscribers");
  assert.equal(words, 1, "one memo computation, shared");
  time.paint();
  time.advance(200);
  assert.equal(editor.reads, 1, "no read when nothing changed");
});

test("a selection-only change reaches only subscribers that ask for it, and keeps the same document read", () => {
  const editor = editorOf(),
    time = clock(),
    ranges = [],
    docs = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler });
  kalam.subscribe("derived", (snapshot) => ranges.push(snapshot.selection.from), { selection: true });
  kalam.subscribe("derived", () => docs.push(1));
  editor.reads = 0;
  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1)));
  time.paint();
  time.advance(200);
  assert.deepEqual(ranges, [1]);
  assert.deepEqual(docs, []);
});

test("normalize runs once per document, before any subscriber sees it", () => {
  const editor = editorOf(),
    time = clock();
  let normalized = 0;
  const kalam = createKalam(editor, {
    scheduler: time.scheduler,
    normalize: (raw) => {
      normalized += 1;
      return { ...raw, normalized: true };
    },
  });
  const seen = [];
  kalam.subscribe("derived", (snapshot) => seen.push(snapshot.json.normalized));
  kalam.subscribe("derived", (snapshot) => seen.push(snapshot.json.normalized));
  editor.type("a");
  time.paint();
  time.advance(200);
  assert.deepEqual(seen, [true, true]);
  assert.equal(normalized, 1);
});

test("paint subscribers run synchronously inside the transaction", () => {
  const editor = editorOf(),
    time = clock(),
    order = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler });
  kalam.subscribe("paint", (transaction) => order.push(`paint-sub:${transaction.docChanged}`));
  kalam.subscribe("derived", () => order.push("derived"));
  editor.type("a");
  assert.deepEqual(order, ["paint-sub:true"]);
  time.paint();
  time.advance(200);
  assert.deepEqual(order, ["paint-sub:true", "derived"]);
});

test("destroy stops everything: no subscriber runs, pending frames and timers are cancelled, the listener is removed", () => {
  const editor = editorOf(),
    time = clock(),
    seen = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler });
  kalam.subscribe("derived", () => seen.push("derived"));
  editor.type("a");
  kalam.destroy();
  time.paint();
  time.advance(1000);
  editor.type("b");
  time.paint();
  time.advance(1000);
  assert.deepEqual(seen, []);
  assert.deepEqual(kalam.subscribe("derived", () => seen.push("late")) instanceof Function, true);
});

test("an unsubscribed listener is not called, even if it was due", () => {
  const editor = editorOf(),
    time = clock(),
    seen = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler });
  const off = kalam.subscribe("derived", () => seen.push("gone"));
  kalam.subscribe("derived", () => seen.push("kept"));
  editor.type("a");
  off();
  time.paint();
  time.advance(200);
  assert.deepEqual(seen, ["kept"]);
});

test("each derived delivery says how it came: scheduled after the paint, or a flush that must land at once", () => {
  const editor = editorOf(),
    time = clock(),
    seen = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler });
  kalam.subscribe("derived", (snapshot, delivery) => seen.push([text(snapshot), delivery.flushed]));
  editor.type("a");
  time.paint();
  time.advance(50);
  editor.type("b");
  kalam.flush();
  assert.deepEqual(seen, [
    ["Rxa", false],
    ["Rxab", true],
  ]);
});

// The draft store (store.ts): the lifted value lives outside React; get() is never older than the last keystroke lifted.
test("a draft store's get() is the last set at once; a set inside a scheduled delivery is drawn as one, a flush redraws it once", () => {
  const store = createDraftStore({ initial: "a" }),
    drawn = [];
  store.subscribe((value, delivery) => drawn.push([value, delivery.flushed]));
  store.set("b");
  assert.equal(store.get(), "b");
  store.within({ flushed: false }, () => {
    store.set((now) => `${now}c`);
    store.within({ flushed: true }, () => store.set("bcd"));
  });
  assert.equal(store.get(), "bcd", "the value is written at once, whatever the delivery");
  assert.deepEqual(
    drawn,
    [
      ["b", true],
      ["bc", false],
      ["bcd", false],
    ],
    "a nested delivery keeps the outer one",
  );
  store.flush();
  store.flush();
  assert.deepEqual(drawn.at(-1), ["bcd", true]);
  assert.equal(drawn.length, 4, "flush redraws a scheduled draw once, and nothing when none is on its way");
  store.set("bcd");
  assert.equal(drawn.length, 4, "an unchanged value is not drawn again");
});

test("a store bound to Kalam lifts each delivery into get(); kalam.flush() lifts the last keystroke and flushes the store", () => {
  const editor = editorOf(""),
    time = clock();
  const kalam = createKalam(editor, { scheduler: time.scheduler });
  const store = createDraftStore({ initial: "", kalam, lift: (_current, snapshot) => text(snapshot) }),
    drawn = [];
  store.subscribe((value, delivery) => drawn.push([value, delivery.flushed]));
  editor.type("ab");
  time.paint();
  time.advance(60);
  assert.equal(store.get(), "ab");
  assert.deepEqual(drawn, [["ab", false]], "a scheduled lift is drawn as scheduled");
  editor.type("c");
  assert.equal(store.get(), "ab", "not lifted before its paint");
  const snapshot = kalam.flush();
  assert.equal(text(snapshot), "abc");
  assert.equal(store.get(), "abc", "a save that flushes first reads the last keystroke from the store");
  assert.deepEqual(drawn.at(-1), ["abc", true]);
  kalam.flush();
  assert.equal(drawn.length, 2, "nothing pending: a second flush draws nothing");
});

test("kalam.flush() urgently redraws a store whose scheduled draw is still on its way; unbind and destroy stop it", () => {
  const editor = editorOf(""),
    time = clock();
  const kalam = createKalam(editor, { scheduler: time.scheduler });
  const store = createDraftStore({ initial: "" }),
    drawn = [];
  const unbind = store.bind(kalam, (_current, snapshot) => text(snapshot));
  store.subscribe((value, delivery) => drawn.push([value, delivery.flushed]));
  editor.type("x");
  time.paint();
  time.advance(60);
  kalam.flush();
  assert.deepEqual(
    drawn,
    [
      ["x", false],
      ["x", true],
    ],
    "the lifted value is drawn urgently at the flush",
  );
  unbind();
  editor.type("y");
  time.paint();
  time.advance(60);
  kalam.flush();
  assert.equal(store.get(), "x", "an unbound store is no longer lifted");
  const other = createDraftStore({ initial: 0 });
  other.within({ flushed: false }, () => other.set(1));
  let flushed = 0;
  other.subscribe((_value, delivery) => {
    if (delivery.flushed) flushed += 1;
  });
  kalam.bindStore(other);
  kalam.destroy();
  kalam.flush();
  assert.equal(flushed, 0, "a destroyed Kalam flushes no store");
});

test("a view reads select(get()) computed once per value, and is drawn with the store's delivery", () => {
  const store = createDraftStore({ initial: { words: "a" } });
  let selects = 0;
  const view = store.view((value) => {
    selects += 1;
    return value.words.toUpperCase();
  });
  assert.equal(view.get(), "A");
  assert.equal(view.get(), "A");
  assert.equal(selects, 1);
  const drawn = [];
  view.subscribe((value, delivery) => drawn.push([value, delivery.flushed]));
  store.within({ flushed: false }, () => store.set({ words: "ab" }));
  assert.equal(view.get(), "AB");
  view.flush();
  assert.deepEqual(drawn, [
    ["AB", false],
    ["AB", true],
  ]);
  assert.equal(selects, 2);
});

test("shareEqual keeps the identity of every part a change did not touch; an atomic key is taken whole", () => {
  const before = {
    advice: "rest",
    lines: [
      { id: "a", dose: "1" },
      { id: "b", dose: "2" },
    ],
    vitals: { bp: "120/80" },
    document: { type: "doc" },
  };
  const after = {
    advice: "rest well",
    lines: [
      { id: "a", dose: "1" },
      { id: "b", dose: "3" },
    ],
    vitals: { bp: "120/80" },
    document: { type: "doc" },
  };
  const shared = shareEqual(before, after, { atomic: (key) => key === "document" });
  assert.deepEqual(shared, after);
  assert.equal(shared.vitals, before.vitals, "an untouched section keeps its identity");
  assert.equal(shared.lines[0], before.lines[0], "an untouched line keeps its identity");
  assert.notEqual(shared.lines[1], before.lines[1]);
  assert.equal(shared.document, after.document, "an atomic key is the new value, not walked");
  assert.equal(shareEqual(before, structuredClone(before)), before, "an equal value is the previous value");
  const store = createDraftStore({ initial: before, share: (current, next) => shareEqual(current, next) });
  let draws = 0;
  store.subscribe(() => {
    draws += 1;
  });
  store.set(structuredClone(before));
  assert.equal(draws, 0, "a set equal to the value now draws nothing");
});
