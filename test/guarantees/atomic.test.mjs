import assert from "node:assert/strict";
import { test } from "node:test";
import { createDraftStore, createKalam } from "../../dist/index.js";
import { editorOf } from "./helpers.mjs";

test("a revision exposes one frozen snapshot, selection, plain JSON and plain memo values", () => {
  const editor = editorOf();
  const kalam = createKalam(editor, {
    normalize: (raw) => ({ ...raw, meta: { tags: ["a"] } }),
  });
  editor.type("a");
  const snapshot = kalam.flush();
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

test("failed store updates leave the previous value intact", () => {
  const store = createDraftStore({
    initial: { count: 1 },
    share: (current, next) => {
      if (next.count < 0) throw new Error("negative count");
      return next;
    },
  });
  assert.throws(() => store.set({ count: -1 }), /negative count/);
  assert.deepEqual(store.get(), { count: 1 });
  assert.throws(
    () =>
      store.set(() => {
        throw new Error("updater failed");
      }),
    /updater failed/,
  );
  assert.deepEqual(store.get(), { count: 1 });
});

test("a failed normalize falls back to the same immutable raw revision", () => {
  const editor = editorOf();
  const failures = [];
  const kalam = createKalam(editor, {
    normalize() {
      throw new Error("bad normalize");
    },
    onFailure: (failure) => failures.push(failure),
  });
  const snapshot = kalam.flush();
  assert.equal(Object.isFrozen(snapshot.json), true);
  assert.equal(snapshot.json.content[0].content[0].text, "Rx");
  assert.equal(failures[0].phase, "normalize");
});
