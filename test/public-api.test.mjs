import assert from "node:assert/strict";
import { test } from "node:test";
import * as main from "../dist/index.js";
import * as react from "../dist/react.js";

/** The runtime surfaces of v1. Change these lists only with a major version. */
const frozenMainRuntime = [
  "KalamError",
  "browserScheduler",
  "createDraftStore",
  "createKalam",
  "isKalamError",
  "shareEqual",
];
const frozenReactRuntime = [
  "inTransition",
  "liftInto",
  "useDraftStore",
  "useKalam",
  "useKalamDerived",
  "useKalamValue",
];

test("the v1 public runtime API is frozen", () => {
  assert.deepEqual(Object.keys(main).sort(), frozenMainRuntime);
  assert.deepEqual(Object.keys(react).sort(), frozenReactRuntime);
});
