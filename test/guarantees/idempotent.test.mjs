import assert from "node:assert/strict";
import { test } from "node:test";
import { createDraftStore, createKalam, shareEqual } from "../../dist/index.js";
import { editorOf, text } from "./helpers.mjs";

test("flush is idempotent and does not redeliver settled work", () => {
  const editor = editorOf();
  const seen = [];
  const kalam = createKalam(editor);
  kalam.subscribe("derived", (snapshot) => seen.push(text(snapshot)));
  editor.type("a");
  const first = kalam.flush();
  const second = kalam.flush();
  assert.deepEqual(seen, ["Rxa"]);
  assert.equal(first.revision, second.revision);
  assert.equal(kalam.pending(), false);
});

test("destroy, unsubscribe and unbind are safe to repeat", () => {
  const editor = editorOf();
  let calls = 0;
  let storeFlushes = 0;
  const kalam = createKalam(editor, {
    onFailure() {
      calls += 1;
    },
  });
  const stop = kalam.subscribe("derived", () => {
    calls += 1;
  });
  const unbind = kalam.bindStore({
    flush() {
      storeFlushes += 1;
    },
  });
  stop();
  stop();
  unbind();
  unbind();
  kalam.destroy();
  kalam.destroy();
  editor.type("a");
  assert.equal(calls, 0);
  assert.equal(storeFlushes, 0);
  assert.doesNotThrow(() => kalam.flush());
});

test("store flush is idempotent and equal values are not redrawn", () => {
  const store = createDraftStore({ initial: "a" });
  let draws = 0;
  store.subscribe(() => {
    draws += 1;
  });
  store.set("b");
  store.flush();
  store.flush();
  store.set("b");
  assert.equal(draws, 1);
});

test("shareEqual returns the same identity when nothing changed and terminates on cycles", () => {
  const before = { nested: { keep: true }, list: [1, 2] };
  assert.equal(shareEqual(before, structuredClone(before)), before);
  const cyclic = { nested: { keep: true } };
  cyclic.self = cyclic;
  const next = { nested: { keep: true } };
  next.self = next;
  const shared = shareEqual(cyclic, next);
  assert.equal(shared.nested, cyclic.nested);
  assert.equal(shared.self, next.self);
});
