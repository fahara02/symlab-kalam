import assert from "node:assert/strict";
import { test } from "node:test";
import { createKalam, isKalamError, KalamError } from "../../dist/index.js";
import { clock, editorOf, text } from "./helpers.mjs";

test("invalid editor and options fail with typed KalamError, never an untyped crash", () => {
  assert.throws(
    () => createKalam(null),
    (error) => isKalamError(error) && error instanceof KalamError && error.code === "INVALID_EDITOR",
  );
  const editor = editorOf();
  assert.throws(
    () => createKalam(editor, { quietMs: -1 }),
    (error) => isKalamError(error) && error.code === "INVALID_OPTIONS" && error.option === "quietMs",
  );
  assert.throws(
    () => createKalam(editor, { scheduler: {} }),
    (error) => isKalamError(error) && error.code === "INVALID_OPTIONS" && error.option === "scheduler",
  );
  const kalam = createKalam(editor);
  assert.throws(
    () => kalam.subscribe("other", () => undefined),
    (error) => isKalamError(error) && error.option === "priority",
  );
  assert.throws(
    () => kalam.bindStore({}),
    (error) => isKalamError(error) && error.code === "INVALID_STORE",
  );
  assert.equal(isKalamError(new Error("plain")), false);
});

test("a throwing paint listener is reported and other paint and derived listeners still run", () => {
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
  assert.equal(failures[0].phase, "paint");
});

test("throwing normalize/getJSON hooks and failure hooks are contained", () => {
  const editor = editorOf();
  const failures = [];
  editor.getJSON = () => {
    throw new Error("host exploded");
  };
  const kalam = createKalam(editor, {
    normalize() {
      throw new Error("normalize exploded");
    },
    onFailure(failure) {
      failures.push(failure);
      throw new Error("hook exploded");
    },
  });
  const seen = [];
  kalam.subscribe("derived", (snapshot) => seen.push(snapshot.json));
  assert.doesNotThrow(() => {
    editor.type("a");
    kalam.flush();
  });
  assert.deepEqual(seen, [], "with no previously normalized document the failed run is skipped");
  assert.ok(failures.some((failure) => failure.phase === "normalize"));
  assert.ok(failures.some((failure) => failure.phase === "host"));
});

test("a host snapshot failure is contained and falls back to the last good snapshot", () => {
  const editor = editorOf();
  const time = clock();
  const failures = [];
  const kalam = createKalam(editor, { scheduler: time.scheduler, onFailure: (failure) => failures.push(failure) });
  kalam.subscribe("derived", () => undefined);
  editor.type("a");
  time.paint();
  time.advance(200);
  const good = kalam.snapshot();
  Object.defineProperty(editor, "state", {
    configurable: true,
    get() {
      throw new Error("state unavailable");
    },
  });
  assert.equal(kalam.flush(), good);
  assert.ok(failures.some((failure) => failure.phase === "host" && failure.option === "snapshot"));
});

test("a throwing scheduler is contained and reported as scheduler failure", () => {
  const editor = editorOf();
  const failures = [];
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
  const seen = [];
  kalam.subscribe("derived", (snapshot) => seen.push(text(snapshot)));
  assert.doesNotThrow(() => editor.type("a"));
  kalam.flush();
  assert.deepEqual(seen, ["Rxa"]);
  assert.ok(failures.length >= 2);
  assert.ok(failures.every((failure) => failure.phase === "scheduler"));
});
