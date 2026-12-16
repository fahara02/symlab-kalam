import assert from "node:assert/strict";
import { test } from "node:test";
import { Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { history } from "@tiptap/pm/history";
import { createDraftStore, createKalam, KalamError, shareEqual } from "../dist/index.js";

const schema = new Schema({
  nodes: { doc: { content: "paragraph+" }, paragraph: { content: "text*", toDOM: () => ["p", 0] }, text: {} },
});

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
  };
  return editor;
}

function clock() {
  let now = 0;
  let seq = 0;
  const frames = new Map();
  const timers = new Map();
  return {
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
    paint() {
      const due = [...frames.values()];
      frames.clear();
      for (const run of due) run();
    },
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const next = [...timers.entries()]
          .filter(([, timer]) => timer.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0];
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

test("a throwing paint listener is reported and does not stop other paint or derived listeners", () => {
  const editor = editorOf();
  const time = clock();
  const failures = [];
  const order = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler, onFailure: (failure) => failures.push(failure) });
  kalam.subscribe("paint", () => {
    throw new Error("paint exploded");
  });
  kalam.subscribe("paint", () => order.push("paint-ok"));
  kalam.subscribe("derived", () => order.push("derived-ok"));
  assert.doesNotThrow(() => editor.type("a"));
  time.paint();
  time.advance(200);
  assert.deepEqual(order, ["paint-ok", "derived-ok"]);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].phase, "paint");
  assert.match(failures[0].error.message, /paint exploded/);
});

test("a throwing derived listener is reported, other due listeners still run, and later work is not stuck", () => {
  const editor = editorOf();
  const time = clock();
  const failures = [];
  const seen = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler, onFailure: (failure) => failures.push(failure) });
  kalam.subscribe("derived", () => {
    throw new Error("derived exploded");
  });
  kalam.subscribe("derived", (snapshot) => seen.push(text(snapshot)));
  editor.type("a");
  time.paint();
  time.advance(200);
  assert.deepEqual(seen, ["Rxa"]);
  assert.equal(failures[0].phase, "derived");
  assert.equal(kalam.pending(), false);
  editor.type("b");
  time.paint();
  time.advance(200);
  assert.deepEqual(seen, ["Rxa", "Rxab"]);
});

test("a throwing onFailure hook is contained and delivery continues", () => {
  const editor = editorOf();
  const time = clock();
  const seen = [];
  const kalam = createKalam(editor, {
    scheduler: time.scheduler,
    onFailure() {
      throw new Error("hook exploded");
    },
  });
  kalam.subscribe("derived", () => {
    throw new Error("listener exploded");
  });
  kalam.subscribe("derived", (snapshot) => seen.push(text(snapshot)));
  editor.type("a");
  assert.doesNotThrow(() => {
    time.paint();
    time.advance(200);
  });
  assert.deepEqual(seen, ["Rxa"]);
});

test("a throwing normalize hook with no previous document skips the run and is reported", () => {
  const editor = editorOf();
  const failures = [];
  const seen = [];
  const kalam = createKalam(editor, {
    normalize() {
      throw new Error("normalize exploded");
    },
    onFailure: (failure) => failures.push(failure),
  });
  kalam.subscribe("derived", (snapshot) => seen.push(text(snapshot)));
  editor.type("a");
  kalam.flush();
  assert.deepEqual(seen, []);
  assert.equal(failures[0].phase, "normalize");
  assert.equal(kalam.pending(), false);
});

test("a throwing getJSON is reported and snapshot.json returns undefined instead of throwing", () => {
  const editor = editorOf();
  const failures = [];
  const seen = [];
  editor.getJSON = () => {
    throw new Error("host exploded");
  };
  const kalam = createKalam(editor, { onFailure: (failure) => failures.push(failure) });
  kalam.subscribe("derived", (snapshot) => seen.push(snapshot.json));
  editor.type("a");
  kalam.flush();
  assert.deepEqual(seen, [undefined]);
  assert.equal(failures[0].phase, "host");
});

test("snapshots, selection, plain JSON and plain memo values are frozen and shared", () => {
  const editor = editorOf();
  const seen = [];
  const kalam = createKalam(editor, {
    normalize: (raw) => ({ ...raw, meta: { tags: ["a"] } }),
  });
  kalam.subscribe("derived", (snapshot) => seen.push(snapshot));
  editor.type("a");
  const snapshot = kalam.flush();
  assert.equal(seen.length, 1);
  assert.equal(snapshot.doc, seen[0].doc);
  assert.equal(snapshot.revision, seen[0].revision);
  assert.equal(snapshot.json, seen[0].json);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.selection), true);
  assert.equal(Object.isFrozen(snapshot.json), true);
  assert.equal(Object.isFrozen(snapshot.json.meta), true);
  assert.equal(Object.isFrozen(snapshot.json.meta.tags), true);
  assert.throws(() => {
    snapshot.revision = 99;
  }, TypeError);
  assert.throws(() => {
    snapshot.json.meta.tags.push("b");
  }, TypeError);
  const memo = snapshot.memo("value", () => ({ count: snapshot.json.content.length }));
  assert.equal(Object.isFrozen(memo), true);
  assert.equal(
    snapshot.memo("value", () => ({ count: -1 })),
    memo,
  );
  assert.throws(() => {
    memo.count = 99;
  }, TypeError);
});

test("invalid editor and options fail early with typed KalamError codes", () => {
  assert.throws(
    () => createKalam(null),
    (error) => error instanceof KalamError && error.code === "INVALID_EDITOR",
  );
  const editor = editorOf();
  assert.throws(
    () => createKalam(editor, { quietMs: -1 }),
    (error) => error instanceof KalamError && error.code === "INVALID_OPTIONS" && error.option === "quietMs",
  );
  assert.throws(
    () => createKalam(editor, { deadlineMs: 0 }),
    (error) => error instanceof KalamError && error.code === "INVALID_OPTIONS" && error.option === "deadlineMs",
  );
  assert.throws(
    () => createKalam(editor, { scheduler: {} }),
    (error) => error instanceof KalamError && error.code === "INVALID_OPTIONS" && error.option === "scheduler",
  );
  const kalam = createKalam(editor);
  assert.throws(
    () => kalam.subscribe("other", () => {}),
    (error) => error instanceof KalamError && error.code === "INVALID_OPTIONS" && error.option === "priority",
  );
  assert.throws(
    () => kalam.bindStore({}),
    (error) => error instanceof KalamError && error.code === "INVALID_STORE",
  );
});

test("scheduler failures are reported and contained; flush still delivers pending work", () => {
  const editor = editorOf();
  const failures = [];
  const seen = [];
  const scheduler = {
    now() {
      throw new Error("now down");
    },
    frame() {
      throw new Error("frame down");
    },
    timeout() {
      throw new Error("timeout down");
    },
  };
  const kalam = createKalam(editor, { scheduler, onFailure: (failure) => failures.push(failure) });
  kalam.subscribe("derived", (snapshot) => seen.push(text(snapshot)));
  assert.doesNotThrow(() => editor.type("a"));
  assert.deepEqual(seen, []);
  kalam.flush();
  assert.deepEqual(seen, ["Rxa"]);
  assert.ok(failures.length >= 2);
  assert.ok(failures.every((failure) => failure.phase === "scheduler"));
});

test("listeners added or removed during delivery see only the next delivery", () => {
  const editor = editorOf();
  const seen = [];
  let stopB;
  let late;
  const kalam = createKalam(editor);
  kalam.subscribe("derived", (snapshot) => {
    seen.push(`A:${text(snapshot)}`);
    stopB?.();
    if (!late) {
      late = true;
      kalam.subscribe("derived", (next) => seen.push(`C:${text(next)}`));
    }
  });
  stopB = kalam.subscribe("derived", () => seen.push("B"));
  editor.type("a");
  kalam.flush();
  assert.deepEqual(seen, ["A:Rxa"]);
  editor.type("b");
  kalam.flush();
  assert.deepEqual(seen, ["A:Rxa", "A:Rxab", "C:Rxab"]);
});

test("store listener failures are isolated and invalid store inputs fail with typed errors", () => {
  const failures = [];
  const seen = [];
  const store = createDraftStore({
    initial: "a",
    onFailure: (failure) => failures.push(failure),
  });
  store.subscribe(() => {
    throw new Error("draw exploded");
  });
  store.subscribe((value, delivery) => seen.push([value, delivery.flushed]));
  assert.doesNotThrow(() => store.set("b"));
  assert.deepEqual(seen, [["b", true]]);
  assert.equal(failures[0].phase, "store");
  assert.throws(
    () => store.within({ flushed: "yes" }, () => {}),
    (error) => error instanceof KalamError && error.code === "INVALID_DELIVERY",
  );
  assert.throws(
    () => createDraftStore({}),
    (error) => error instanceof KalamError && error.code === "INVALID_OPTIONS" && error.option === "options",
  );
});

test("shareEqual terminates on cyclic values and still shares untouched acyclic parts", () => {
  const before = { nested: { keep: true }, list: [1, 2] };
  before.self = before;
  const after = { nested: { keep: true }, list: [1, 3] };
  after.self = after;
  const shared = shareEqual(before, after);
  assert.equal(shared.nested, before.nested);
  assert.notEqual(shared.list, before.list);
  assert.notEqual(shared, before);
  assert.equal(shared.self, after.self);
});
