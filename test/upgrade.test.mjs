import assert from "node:assert/strict";
import { test } from "node:test";
import { performance } from "node:perf_hooks";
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
    on: (_event, listener) => listeners.add(listener),
    off: (_event, listener) => listeners.delete(listener),
    getJSON() {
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

function timedScheduler() {
  let seq = 0;
  const frames = new Map();
  const timers = new Map();
  const scheduler = {
    now: () => performance.now(),
    frame: (run) => {
      const id = ++seq;
      frames.set(id, run);
      return () => frames.delete(id);
    },
    timeout: (run, ms) => {
      const id = ++seq;
      timers.set(id, { at: performance.now() + Math.max(0, ms), run });
      return () => timers.delete(id);
    },
  };
  return {
    scheduler,
    get timerCount() {
      return timers.size;
    },
    paint() {
      const due = [...frames.values()];
      frames.clear();
      for (const run of due) run();
    },
    nextTimer() {
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) return false;
      timers.delete(next[0]);
      next[1].run();
      return true;
    },
  };
}

function busy(ms) {
  const until = performance.now() + ms;
  while (performance.now() < until);
}

const text = (snapshot) => snapshot.json.content[0].content?.map((node) => node.text).join("") ?? "";

test("task1: derived work runs by the deadline even when frames never arrive (hidden tab)", () => {
  const editor = editorOf();
  const time = clock();
  const seen = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler, quietMs: 50, deadlineMs: 100 });
  kalam.subscribe("derived", (snapshot) => seen.push(snapshot.revision));
  for (let index = 0; index < 500; index += 1) {
    editor.type("x");
    time.advance(10);
  }
  assert.ok(
    seen.length >= Math.floor(5000 / (100 + 16)) - 2,
    `delivered ${seen.length} times in 5 s without any frames`,
  );
  time.advance(200);
  assert.equal(kalam.pending(), false);
});

test("task1: a frame already requested is kept instead of cancelled and asked again on every transaction", () => {
  const editor = editorOf();
  const time = clock();
  let frameRequests = 0;
  let frameCancels = 0;
  const scheduler = {
    ...time.scheduler,
    frame: (run) => {
      frameRequests += 1;
      const cancel = time.scheduler.frame(run);
      return () => {
        frameCancels += 1;
        cancel();
      };
    },
  };
  const seen = [];
  const kalam = createKalam(editor, { scheduler });
  kalam.subscribe("derived", () => seen.push("derived"));
  for (let index = 0; index < 5; index += 1) {
    editor.type("a");
    time.advance(10);
  }
  assert.equal(frameRequests, 1);
  assert.equal(frameCancels, 0);
  time.paint();
  time.advance(100);
  assert.equal(seen.length, 1);
});

test("task2: a flush with nothing pending does not run settled listeners again", () => {
  const editor = editorOf();
  const time = clock();
  const seen = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler });
  kalam.subscribe("derived", (snapshot, delivery) => seen.push([text(snapshot), delivery.flushed]));
  editor.type("a");
  time.paint();
  time.advance(200);
  kalam.flush();
  kalam.flush();
  assert.deepEqual(seen, [["Rxa", false]], "useKalamValue redraws through a bound store instead");
});

test("task5: moving the caret during a pause leaves the rest of the run to finish", () => {
  const editor = editorOf();
  const time = timedScheduler();
  const ran = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler, quietMs: 0, sliceMs: 0 });
  kalam.subscribe("derived", () => ran.push("first"));
  kalam.subscribe("derived", () => ran.push("second"));
  editor.type("a");
  time.paint();
  while (ran.length === 0 && time.nextTimer());
  assert.deepEqual(ran, ["first"]);
  editor.dispatch(editor.state.tr.setSelection(TextSelection.atStart(editor.state.doc)));
  while (time.nextTimer());
  assert.deepEqual(ran, ["first", "second"]);
  assert.equal(kalam.pending(), false);
});

test("task5: typing that interrupts every run cannot starve the last listener", () => {
  const editor = editorOf();
  const time = timedScheduler();
  const runs = { one: 0, two: 0, three: 0 };
  const kalam = createKalam(editor, { scheduler: time.scheduler, quietMs: 0, sliceMs: 0 });
  for (const name of Object.keys(runs)) kalam.subscribe("derived", () => (runs[name] += 1));
  const total = () => runs.one + runs.two + runs.three;
  for (let key = 0; key < 30; key += 1) {
    const before = total();
    editor.type("a");
    time.paint();
    while (total() === before && time.nextTimer()); // one listener runs, then the next key lands
  }
  assert.deepEqual(runs, { one: 10, two: 10, three: 10 });
});

test("task3: a failed snapshot read keeps pending work and delivers after the editor recovers", () => {
  const editor = editorOf();
  const time = clock();
  const failures = [];
  const seen = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler, onFailure: (failure) => failures.push(failure) });
  kalam.subscribe("derived", (snapshot) => seen.push(text(snapshot)));
  editor.type("a");
  const healthy = editor.state;
  let failed = false;
  Object.defineProperty(editor, "state", {
    configurable: true,
    get() {
      if (!failed) {
        failed = true;
        throw new Error("state down");
      }
      return healthy;
    },
  });
  time.paint();
  time.advance(200);
  assert.deepEqual(seen, ["Rxa"]);
  assert.equal(kalam.pending(), false);
  assert.ok(failures.some((failure) => failure.phase === "host" && failure.option === "snapshot"));
});

test("task3: an editor that always throws is retried a bounded number of times and does not loop", () => {
  const editor = editorOf();
  const time = clock();
  const failures = [];
  const seen = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler, onFailure: (failure) => failures.push(failure) });
  kalam.subscribe("derived", (snapshot) => seen.push(text(snapshot)));
  editor.type("a");
  Object.defineProperty(editor, "state", {
    configurable: true,
    get() {
      throw new Error("state down");
    },
  });
  time.paint();
  time.advance(5000);
  const snapshotFailures = () => failures.filter((failure) => failure.option === "snapshot").length;
  const count = snapshotFailures();
  assert.ok(count >= 2 && count <= 10, `bounded retries (${count})`);
  assert.deepEqual(seen, []);
  assert.equal(kalam.pending(), false);
  time.advance(5000);
  assert.equal(snapshotFailures(), count, "no further retries after the limit");
});

test("task4: revision counts docChanged transactions and failure reports carry the same number", () => {
  const editor = editorOf();
  const failures = [];
  const revisions = [];
  const kalam = createKalam(editor, { onFailure: (failure) => failures.push(failure) });
  kalam.subscribe("derived", (snapshot) => revisions.push(snapshot.revision));
  kalam.subscribe("derived", () => {
    throw new Error("boom");
  });
  editor.type("abc");
  const snapshot = kalam.flush();
  assert.equal(snapshot.revision, 3);
  assert.deepEqual(revisions, [3]);
  const derivedFailure = failures.find((failure) => failure.phase === "derived");
  assert.equal(derivedFailure.revision, 3, "onFailure reports the document revision");
  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1)));
  assert.equal(kalam.flush().revision, 3, "a selection-only change is not a document change");
});

test("task5: scheduled listeners are sliced between tasks with one frozen snapshot across pauses", () => {
  const editor = editorOf();
  const time = timedScheduler();
  const snapshots = [];
  const order = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler, quietMs: 0, deadlineMs: 1000, sliceMs: 8 });
  for (let index = 0; index < 8; index += 1) {
    kalam.subscribe("derived", (snapshot) => {
      busy(10);
      snapshots.push(snapshot);
      order.push(index);
    });
  }
  editor.type("a");
  time.paint();
  const firstStarted = performance.now();
  assert.equal(time.nextTimer(), true);
  const firstElapsed = performance.now() - firstStarted;
  assert.ok(firstElapsed < 35, `the first task held the thread for ${firstElapsed} ms`);
  assert.equal(order.length, 1);
  assert.ok(kalam.pending(), "remaining listeners stay due during the pause");
  while (order.length < 8) {
    const started = performance.now();
    assert.equal(time.nextTimer(), true);
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 35, `a slice held the thread for ${elapsed} ms`);
  }
  assert.deepEqual(order, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.ok(
    snapshots.every((snapshot) => snapshot === snapshots[0]),
    "one snapshot for the whole run",
  );
  assert.equal(kalam.pending(), false);
});

test("task5: flush never pauses between listeners", () => {
  const editor = editorOf();
  const time = timedScheduler();
  const deliveries = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler, sliceMs: 8 });
  for (let index = 0; index < 8; index += 1) {
    kalam.subscribe("derived", (_snapshot, delivery) => {
      busy(10);
      deliveries.push(delivery.flushed);
    });
  }
  editor.type("a");
  kalam.flush();
  assert.deepEqual(deliveries, [true, true, true, true, true, true, true, true]);
  assert.equal(kalam.pending(), false);
});

test("task5: a new transaction during a pause abandons the rest and keeps it due", () => {
  const editor = editorOf();
  const time = timedScheduler();
  const seen = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler, quietMs: 0, sliceMs: 0 });
  for (let index = 0; index < 8; index += 1) {
    kalam.subscribe("derived", (snapshot) => seen.push(text(snapshot)));
  }
  editor.type("a");
  time.paint();
  assert.equal(time.nextTimer(), true);
  assert.deepEqual(seen, ["Rxa"]);
  editor.type("b");
  assert.ok(kalam.pending());
  time.paint();
  let guard = 0;
  while (time.timerCount > 0 && guard < 50) {
    time.nextTimer();
    guard += 1;
  }
  assert.deepEqual(seen, ["Rxa", "Rxab", "Rxab", "Rxab", "Rxab", "Rxab", "Rxab", "Rxab", "Rxab"]);
  assert.equal(kalam.pending(), false);
});

test("task5: a continuation uses scheduler.yield when it exists", () => {
  const editor = editorOf();
  const time = timedScheduler();
  let yields = 0;
  const scheduler = {
    ...time.scheduler,
    yield: (run) => {
      yields += 1;
      return time.scheduler.timeout(run, 0);
    },
  };
  const kalam = createKalam(editor, { scheduler, quietMs: 0, sliceMs: 0 });
  kalam.subscribe("derived", () => undefined);
  kalam.subscribe("derived", () => undefined);
  editor.type("a");
  time.paint();
  time.nextTimer();
  assert.equal(yields, 1);
  while (time.timerCount > 0) time.nextTimer();
  assert.equal(kalam.pending(), false);
});

test("invalid sliceMs fails early with a typed error", () => {
  assert.throws(
    () => createKalam(editorOf(), { sliceMs: -1 }),
    (error) => error instanceof KalamError && error.code === "INVALID_OPTIONS" && error.option === "sliceMs",
  );
});

test("task6: view listeners fire only when their slice changes, and flush still redraws a pending scheduled change", () => {
  const store = createDraftStore({ initial: { a: 1, b: 1 } });
  const view = store.view((value) => value.a);
  const drawn = [];
  view.subscribe((value, delivery) => drawn.push([value, delivery.flushed]));
  for (let counter = 2; counter < 12; counter += 1) store.set({ a: 1, b: counter });
  assert.deepEqual(drawn, [], "ten changes to another field do not wake the a view");
  store.within({ flushed: false }, () => store.set({ a: 2, b: 2 }));
  assert.deepEqual(drawn, [[2, false]]);
  store.flush();
  assert.deepEqual(drawn, [
    [2, false],
    [2, true],
  ]);
  store.flush();
  assert.equal(drawn.length, 2);
  const nanStore = createDraftStore({ initial: { a: Number.NaN, b: 0 } });
  const nanView = nanStore.view((value) => value.a);
  let nanWakes = 0;
  nanView.subscribe(() => {
    nanWakes += 1;
  });
  nanStore.set({ a: Number.NaN, b: 1 });
  assert.equal(nanWakes, 0, "Object.is treats NaN as equal");
  assert.throws(
    () => view.subscribe(null),
    (error) => error instanceof KalamError && error.code === "INVALID_OPTIONS" && error.option === "listener",
  );
});

test("task7: memo accepts a function key and reports a string key used with two different functions", () => {
  const editor = editorOf();
  const failures = [];
  const stringSnapshot = createKalam(editor, { onFailure: (failure) => failures.push(failure) }).flush();
  let computations = 0;
  const countWords = (snapshot) => {
    computations += 1;
    return text(snapshot).length;
  };
  assert.equal(stringSnapshot.memo(countWords), 2);
  assert.equal(stringSnapshot.memo(countWords), 2);
  assert.equal(computations, 1, "a function key caches by the function itself");
  const other = () => 99;
  assert.equal(stringSnapshot.memo("same-key", countWords), 2);
  assert.equal(stringSnapshot.memo("same-key", other), 2, "the first value stays cached");
  assert.equal(failures.length, 1);
  assert.equal(failures[0].phase, "derived");
  assert.equal(failures[0].option, "memo");
  assert.match(failures[0].error.message, /same-key/);
  stringSnapshot.memo("inline", (snapshot) => text(snapshot).length);
  stringSnapshot.memo("inline", (snapshot) => text(snapshot).length);
  assert.equal(failures.filter((failure) => failure.option === "memo").length, 1, "same source does not collide");
  assert.equal(
    stringSnapshot.memo((snapshot) => text(snapshot).length),
    2,
  );
  assert.notEqual(
    stringSnapshot.memo(() => 1),
    stringSnapshot.memo(() => 2),
  );
});

test("task8: a failed normalize falls back to the last document that normalized", () => {
  const editor = editorOf("Rx");
  const time = clock();
  const failures = [];
  const seen = [];
  let fail = false;
  let calls = 0;
  const kalam = createKalam(editor, {
    scheduler: time.scheduler,
    normalize(raw) {
      calls += 1;
      if (fail) throw new Error("bad normalize");
      return { kind: "good", text: raw.content[0].content?.[0]?.text ?? "" };
    },
    onFailure: (failure) => failures.push(failure),
  });
  kalam.subscribe("derived", (snapshot) => seen.push(snapshot));
  editor.type("a");
  time.paint();
  time.advance(200);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].json, { kind: "good", text: "Rxa" });
  fail = true;
  editor.type("b");
  time.paint();
  time.advance(200);
  assert.equal(seen.length, 2, "the run still delivers with the last good document");
  assert.equal(seen[1].json, seen[0].json);
  assert.equal(seen[1].revision, 2);
  assert.equal(failures.filter((failure) => failure.phase === "normalize").length, 1);
  assert.equal(calls, 2, "normalize ran once per revision");
});

test("task8: a failed normalize with no previous document skips the run and reports it", () => {
  const editor = editorOf();
  const time = clock();
  const failures = [];
  const seen = [];
  let fail = true;
  const kalam = createKalam(editor, {
    scheduler: time.scheduler,
    normalize(raw) {
      if (fail) throw new Error("bad normalize");
      return { text: raw.content[0].content?.[0]?.text ?? "" };
    },
    onFailure: (failure) => failures.push(failure),
  });
  kalam.subscribe("derived", (snapshot) => seen.push(snapshot));
  editor.type("a");
  time.paint();
  time.advance(200);
  assert.deepEqual(seen, []);
  assert.equal(failures.filter((failure) => failure.phase === "normalize").length, 1);
  assert.equal(kalam.pending(), false);
  fail = false;
  editor.type("b");
  time.paint();
  time.advance(200);
  assert.deepEqual(
    seen.map((snapshot) => snapshot.json.text),
    ["Rxab"],
  );
});

test("task9: shareEqual keeps item identities across one insert or removal at the top", () => {
  const before = { lines: Array.from({ length: 100 }, (_, index) => ({ id: String(index), dose: "1" })) };
  const inserted = { lines: [{ id: "new", dose: "0" }, ...before.lines.map((line) => ({ ...line }))] };
  const sharedInsert = shareEqual(before, inserted);
  assert.equal(sharedInsert.lines.length, 101);
  let keptInsert = 0;
  for (let index = 0; index < 100; index += 1) {
    if (sharedInsert.lines[index + 1] === before.lines[index]) keptInsert += 1;
  }
  assert.equal(keptInsert, 100);
  assert.deepEqual(sharedInsert, inserted);
  const removingBefore = { lines: [{ id: "new", dose: "0" }, ...before.lines] };
  const removed = { lines: before.lines.map((line) => ({ ...line })) };
  const sharedRemove = shareEqual(removingBefore, removed);
  let keptRemove = 0;
  for (let index = 0; index < 100; index += 1) {
    if (sharedRemove.lines[index] === removingBefore.lines[index + 1]) keptRemove += 1;
  }
  assert.equal(keptRemove, 100);
  assert.deepEqual(sharedRemove, removed);
});

test("task9: shareEqual key leaves null, text and numbers alone", () => {
  const before = { items: [null, "a", 3, { id: 1, n: 1 }] };
  const after = { items: ["a", null, { id: 1, n: 1 }, 3] };
  const shared = shareEqual(before, after, { key: (item) => item.id });
  assert.deepEqual(shared, after);
  assert.equal(shared.items[2], before.items[3]);
});

test("task9: shareEqual key matches array items across inserts, moves and edits", () => {
  const before = {
    lines: [
      { id: "a", dose: "1", meta: { keep: true } },
      { id: "b", dose: "2", meta: { keep: true } },
      { id: "c", dose: "3", meta: { keep: true } },
    ],
  };
  const after = {
    lines: [
      { id: "new", dose: "0", meta: { keep: false } },
      { id: "c", dose: "30", meta: { keep: true } },
      { id: "a", dose: "1", meta: { keep: true } },
      { id: "b", dose: "2", meta: { keep: true } },
    ],
  };
  const shared = shareEqual(before, after, { key: (item) => item.id });
  assert.equal(shared.lines[0], after.lines[0]);
  assert.notEqual(shared.lines[1], before.lines[2]);
  assert.equal(shared.lines[1].meta, before.lines[2].meta);
  assert.equal(shared.lines[2], before.lines[0]);
  assert.equal(shared.lines[3], before.lines[1]);
  assert.deepEqual(shared, after);
});
