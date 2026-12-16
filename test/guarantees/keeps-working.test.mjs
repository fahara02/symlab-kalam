import assert from "node:assert/strict";
import { test } from "node:test";
import { createKalam } from "../../dist/index.js";
import { clock, editorOf, text } from "./helpers.mjs";

test("after a throwing derived listener the next delivery still runs normally", () => {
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
  assert.equal(kalam.pending(), false);
  editor.type("b");
  time.paint();
  time.advance(200);
  assert.deepEqual(seen, ["Rxa", "Rxab"]);
  assert.equal(failures[0].phase, "derived");
});

test("a failing injected scheduler falls back and still delivers work", { timeout: 4000 }, async () => {
  const editor = editorOf();
  const failures = [];
  const failing = {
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
  const kalam = createKalam(editor, { scheduler: failing, onFailure: (failure) => failures.push(failure) });
  const seen = [];
  kalam.subscribe("derived", (snapshot) => seen.push(text(snapshot)));
  editor.type("a");
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(seen, ["Rxa"]);
  assert.ok(failures.some((failure) => failure.phase === "scheduler"));
  kalam.destroy();
});

test("a normalized read failure skips that run, reports once, and later transactions still deliver", () => {
  const editor = editorOf();
  const time = clock();
  const failures = [];
  let normalizeCalls = 0;
  const kalam = createKalam(editor, {
    scheduler: time.scheduler,
    normalize(raw) {
      normalizeCalls += 1;
      if (normalizeCalls === 1) throw new Error("bad normalize");
      return raw;
    },
    onFailure: (failure) => failures.push(failure),
  });
  const seen = [];
  kalam.subscribe("derived", (snapshot) => seen.push(text(snapshot)));
  editor.type("a");
  time.paint();
  time.advance(200);
  assert.deepEqual(seen, []);
  assert.equal(failures.filter((failure) => failure.phase === "normalize").length, 1);
  editor.type("b");
  time.paint();
  time.advance(200);
  assert.deepEqual(seen, ["Rxab"]);
  assert.equal(failures.filter((failure) => failure.phase === "normalize").length, 1);
});
