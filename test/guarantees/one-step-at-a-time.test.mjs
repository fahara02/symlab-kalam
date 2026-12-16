import assert from "node:assert/strict";
import { test } from "node:test";
import { createKalam } from "../../dist/index.js";
import { clock, editorOf, text } from "./helpers.mjs";

test("flush inside a derived listener cannot re-enter and double-deliver", () => {
  const editor = editorOf();
  const time = clock();
  const deliveries = [];
  const calls = { first: 0, second: 0 };
  const kalam = createKalam(editor, { scheduler: time.scheduler });
  kalam.subscribe("derived", (_snapshot, delivery) => {
    calls.first += 1;
    deliveries.push(["first", delivery.flushed]);
    if (calls.first === 1) kalam.flush();
  });
  kalam.subscribe("derived", (_snapshot, delivery) => {
    calls.second += 1;
    deliveries.push(["second", delivery.flushed]);
  });
  editor.type("a");
  time.paint();
  time.advance(200);
  assert.equal(calls.first, 1);
  assert.equal(calls.second, 1);
  assert.deepEqual(deliveries, [
    ["first", false],
    ["second", true],
  ]);
});

test("a transaction dispatched during delivery waits for its own paint frame", () => {
  const editor = editorOf();
  const time = clock();
  const seen = [];
  let triggered = false;
  const kalam = createKalam(editor, { scheduler: time.scheduler });
  kalam.subscribe("derived", (snapshot) => {
    seen.push(text(snapshot));
    if (!triggered) {
      triggered = true;
      editor.type("b");
    }
  });
  editor.type("a");
  time.paint();
  time.advance(200);
  assert.deepEqual(seen, ["Rxa"]);
  assert.equal(kalam.pending(), true);
  time.paint();
  time.advance(200);
  assert.deepEqual(seen, ["Rxa", "Rxab"]);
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
