import assert from "node:assert/strict";
import { test } from "node:test";
import { createDraftStore, createKalam } from "../../dist/index.js";
import { clock, editorOf, text } from "./helpers.mjs";

test("one throwing derived listener does not stop the other due listeners", () => {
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
  assert.equal(failures.length, 1);
  assert.equal(failures[0].revision, 1);
  assert.equal(failures[0].flushed, false);
});

test("a throwing paint listener is isolated from paint and derived siblings", () => {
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
  editor.type("a");
  time.paint();
  time.advance(200);
  assert.deepEqual(order, ["paint-ok", "derived-ok"]);
  assert.equal(failures[0].phase, "paint");
});

test("store listener faults are reported and other store listeners still run", () => {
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
});

test("a failing bound store flush does not stop other stores or delivery", () => {
  const editor = editorOf();
  const time = clock();
  const failures = [];
  const seen = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler, onFailure: (failure) => failures.push(failure) });
  kalam.bindStore({
    flush() {
      throw new Error("store flush failed");
    },
  });
  kalam.bindStore({
    flush() {
      seen.push("second-store");
    },
  });
  editor.type("a");
  assert.doesNotThrow(() => kalam.flush());
  assert.deepEqual(seen, ["second-store"]);
  assert.ok(failures.some((failure) => failure.phase === "host" && failure.option === "store"));
});
