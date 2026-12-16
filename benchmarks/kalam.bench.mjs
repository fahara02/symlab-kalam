/**
 * Kalam micro-benchmarks. Run with `npm run bench` (builds dist first).
 *
 * Measures the hot paths described in the README: derived delivery/flush, draft store updates,
 * structural sharing for slices, and memoized snapshot reads.
 */
import { performance } from "node:perf_hooks";
import { createDraftStore, createKalam, shareEqual } from "../dist/index.js";

const scheduler = {
  now: () => 0,
  frame: () => () => undefined,
  timeout: () => () => undefined,
};

function editorOf() {
  const listeners = new Set();
  const editor = {
    state: { doc: { version: 0 }, selection: { from: 0, to: 0 } },
    on: (_event, listener) => listeners.add(listener),
    off: (_event, listener) => listeners.delete(listener),
    getJSON: () => ({ version: 1, content: [] }),
    emit() {
      editor.state = { ...editor.state, doc: { version: editor.state.doc.version + 1 } };
      for (const listener of [...listeners]) listener({ transaction: { docChanged: true } });
    },
  };
  return editor;
}

function bench(name, iterations, run) {
  for (let i = 0; i < Math.min(iterations, 1000); i++) run(i);
  const started = performance.now();
  for (let i = 0; i < iterations; i++) run(i);
  const elapsed = performance.now() - started;
  const perSecond = iterations / (elapsed / 1000);
  console.log(`${name.padEnd(42)} ${elapsed.toFixed(1).padStart(9)} ms  ${perSecond.toFixed(0).padStart(12)} ops/s`);
  return { name, iterations, elapsed, perSecond };
}

const results = [];

results.push(
  bench("draft store set (unchanged slice)", 100_000, () => {
    const store = createDraftStore({ initial: 1 });
    store.set(1);
  }),
);

results.push(
  bench("draft store set (changed)", 100_000, () => {
    const store = createDraftStore({ initial: 0 });
    store.set(1);
  }),
);

const before = {
  advice: "rest",
  lines: Array.from({ length: 100 }, (_, index) => ({ id: String(index), dose: "1" })),
  vitals: { bp: "120/80", pulse: 72 },
};
const after = {
  advice: "rest well",
  lines: before.lines.map((line, index) => (index === 50 ? { ...line, dose: "2" } : { ...line })),
  vitals: { ...before.vitals },
};

results.push(bench("shareEqual 100-line draft", 20_000, () => shareEqual(before, after)));

{
  const editor = editorOf();
  const kalam = createKalam(editor, { scheduler });
  for (let i = 0; i < 10; i++) kalam.subscribe("derived", (snapshot) => void snapshot.revision);
  results.push(
    bench("derived delivery, 10 subscribers", 20_000, () => {
      editor.emit();
      kalam.flush();
    }),
  );
  kalam.destroy();
}

{
  const editor = editorOf();
  const kalam = createKalam(editor, { scheduler });
  const snapshot = kalam.snapshot();
  let calls = 0;
  snapshot.memo("words", () => {
    calls += 1;
    return 42;
  });
  results.push(
    bench("memoized snapshot read", 1_000_000, () => {
      if (snapshot.memo("words", () => (calls += 1)) !== 42) throw new Error("memo changed");
    }),
  );
  kalam.destroy();
}

global.gc?.();
const heapBefore = process.memoryUsage().heapUsed;
const kept = [];
for (let i = 0; i < 10_000; i++) kept.push(createDraftStore({ initial: i }));
global.gc?.();
const heapAfter = process.memoryUsage().heapUsed;
const mb = (heapAfter - heapBefore) / (1024 * 1024);
console.log(`\nmemory: 10,000 draft stores - ${mb.toFixed(1)} MB heap delta (${kept.length} stores retained)`);
console.log(`completed ${results.length} benchmark groups`);
