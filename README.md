<p align="center">
  <img src="assets/logo.png" alt="Symlab Kalam" width="240" />
</p>

<h1 align="center">Symlab Kalam</h1>

<p align="center">
  <strong>Paint-first keystroke scheduling for ProseMirror/TipTap editors.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@fhr-den/symlab-kalam"><img src="https://img.shields.io/npm/v/@fhr-den/symlab-kalam?style=for-the-badge&color=0bb5e0" alt="npm version" /></a>
  <a href="https://fahara02.github.io/symlab-kalam/"><img src="https://img.shields.io/badge/lab-live-0f2f56?style=for-the-badge&logo=githubpages&logoColor=white" alt="Live Kalam lab" /></a>
  <img src="https://img.shields.io/badge/prosemirror%20%2F%20tiptap-3.31-0f2f56?style=for-the-badge" alt="ProseMirror / TipTap" />
  <img src="https://img.shields.io/badge/runtime%20dependencies-0-0bb5e0?style=for-the-badge" alt="Zero runtime dependencies" />
  <img src="https://img.shields.io/badge/React-optional%20peer-0f2f56?style=for-the-badge&logo=react&logoColor=white" alt="Optional React peer" />
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-0f2f56?style=for-the-badge" alt="MIT license" /></a>
</p>

> **Type. Paint. Then think.** `@fhr-den/symlab-kalam` is a small TypeScript library for paint-first editors built on
> ProseMirror/TipTap. It keeps keystrokes on the paint path and defers, coalesces, and shares derived work such as
> document snapshots and React state updates.

## 🎨 See it live

<a href="https://fahara02.github.io/symlab-kalam/">
  <img src="assets/lab-preview.jpg" alt="Kalam Lab — live editor scheduling with paint and derived lanes" width="100%" />
</a>

<p align="center"><sub><strong><a href="https://fahara02.github.io/symlab-kalam/">Open the Kalam Lab ↗</a></strong> — type in a live prescription note and watch the paint lane react instantly while derived work collapses into fewer runs.</sub></p>

### At a glance

- ⚡ **Paint first.** Paint subscribers run synchronously inside the transaction; keep them tiny and never walk the document there.
- 🧩 **Derived work coalesces.** Typing bursts collapse into one derived run after paint, bounded by `quietMs` and `deadlineMs`.
- ❄️ **One frozen snapshot.** Every due subscriber reads the same immutable snapshot, plain JSON and memo map for a revision.
- ⚛️ **React without keystroke renders.** The optional `/react` entry updates derived state under transitions.
- 🗂️ **Draft store outside React.** `createDraftStore` and `shareEqual` keep untouched slices and redraw only changed ones.
- 💾 **Save the last keystroke.** `flush()` settles pending derived work and bound stores synchronously before a save.

## Quick start

### 1. Install

```sh
npm install @fhr-den/symlab-kalam
```

### 2. Create Kalam for your editor

```ts
import { createKalam } from "@fhr-den/symlab-kalam";

const kalam = createKalam(editor);

const stop = kalam.subscribe("derived", (snapshot) => {
  renderDerivedState(snapshot);
});

// Settle pending derived work before a save, blur, or navigation.
kalam.flush();
```

### 3. Clean up when the editor unmounts

```ts
stop();
kalam.destroy();
```

> [!TIP]
> **Saving, signing, picking or navigating?** Call `kalam.flush()` first. It delivers pending derived work and bound
> stores synchronously, so the save always carries the last keystroke.

The React entry point lives at `@fhr-den/symlab-kalam/react`:

```ts
import { useKalam, useKalamDerived, useKalamValue, inTransition } from "@fhr-den/symlab-kalam/react";
```

## ✨ Highlights

- 🎨 **Paint first.** Derived subscribers run after the next paint, never inside the transaction's dispatch.
- 🧩 **Coalesced work.** Typing bursts collapse into one derived run with the latest snapshot.
- ❄️ **Shared snapshots.** Every subscriber reads the same immutable snapshot and lazy text index for a revision.
- ⚛️ **React binding.** `useKalam`, `useKalamDerived`, `useKalamValue`, and `inTransition` keep derived renders out of the keystroke path.
- 🗂️ **Draft store.** `createDraftStore` and `shareEqual` keep untouched slices and redraw only changed ones.

## ⚙️ Options

```ts
const kalam = createKalam(editor, {
  scheduler, // default: browserScheduler() (frame, timeout, clock)
  quietMs: 50, // quiet gap after the paint frame before derived work runs
  deadlineMs: 150, // longest a change waits while typing continues
  normalize, // applied once per document JSON read
  onFailure, // receives contained failures; throws in the hook are ignored
});
```

Options are read once when Kalam attaches. In the React binding, `useKalam(editor, options)` attaches when `editor`
changes; changing `options` does not re-attach an already attached editor.

## 🛡️ Errors and guarantees

Kalam follows the Symlab two-tier error model:

- **Boundary errors:** invalid editor/options/store inputs throw `KalamError` with a stable code
  (`INVALID_EDITOR`, `INVALID_OPTIONS`, `INVALID_DELIVERY`, `INVALID_STORE`), optional `option` context and `cause`.
  Use `isKalamError(error)` to recognise Kalam's own errors.
- **Contained failures:** runtime faults are reported through `onFailure` and never stop the rest of Kalam.

```ts
import { createKalam, isKalamError } from "@fhr-den/symlab-kalam";

const kalam = createKalam(editor, {
  onFailure(failure) {
    console.error(failure.phase, failure.revision, failure.error);
  },
});
```

`KalamFailure` carries `phase` (`paint`, `derived`, `store`, `normalize`, `scheduler`, `host`), the original `error`,
and optional `revision`, `flushed` and `option` context.

Kalam 1.0 guarantees:

1. **Contained failures:** throwing paint/derived listeners, store listeners, normalize/getJSON hooks, scheduler methods,
   or failure hooks never escape the delivery path; they are reported once through `onFailure`.
2. **Always continues:** after a contained fault, the next transaction and `flush()` still work. A failing injected
   scheduler falls back to the browser scheduler so pending work is not stranded.
3. **Atomic snapshots and stores:** one frozen snapshot is shared per document revision; a failed listener does not
   corrupt what others see; a failed `store.set` (throwing updater or share) leaves the previous value intact.
4. **Serialized delivery:** derived delivery is single-flight. Calling `flush()` inside a listener cannot re-enter or
   deliver an entry twice; a transaction dispatched during delivery waits for its own paint frame.
5. **Idempotent lifecycle:** `flush()`, `destroy()`, unsubscribe and store flush operations are safe to repeat and cancel
   pending work.
6. **Typed boundary errors:** invalid inputs fail early with `KalamError` and `isKalamError`, distinguishable from
   contained runtime failures.

## 🤝 The six guarantees

Every Symlab library keeps the same six guarantees. Each guarantee has its own attack-test file in
[test/guarantees/](test/guarantees).

| Guarantee                    | Promise                                                                                                                         | How Kalam keeps it                                                                                                                                                     | Tests                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| **Nothing throws**           | A failure is reported through the library's typed error/result channel; an unexpected fault never escapes as an uncaught crash. | boundary mistakes raise branded `KalamError` (`isKalamError`); callback, host and scheduler faults are contained through `onFailure`, with last-good snapshot fallback | `nothing-throws.test.mjs`          |
| **Always keeps working**     | After any contained fault the next operation runs normally; pending work is not stranded and nothing waits for ever.            | the next transaction and `flush()` run normally; a failing injected scheduler falls back to the browser scheduler                                                      | `keeps-working.test.mjs`           |
| **Action faults don't halt** | A failing action, listener or callback is reported, and the surrounding step, stream or cleanup still completes.                | throwing paint/derived/store listeners and normalize/getJSON hooks are reported while sibling listeners and store flushes continue                                     | `action-faults-dont-halt.test.mjs` |
| **Atomic**                   | Refused or failed work changes nothing shared and never exposes a half-finished result.                                         | one frozen snapshot, selection, plain JSON and memo set per revision; a failed `store.set` leaves the previous value intact                                            | `atomic.test.mjs`                  |
| **Idempotent**               | Repeating a request, flush, stop or cleanup has the same effect as doing it once; safe-to-repeat work runs once.                | `flush()`, `destroy()`, unsubscribe, unbind and store flush are safe to repeat; reentrant `flush()` cannot double-deliver                                              | `idempotent.test.mjs`              |
| **One step at a time**       | Operations run in order and complete before the next starts; snapshots never show half a step.                                  | derived delivery is single-flight; a transaction dispatched during delivery waits for its own paint frame                                                              | `one-step-at-a-time.test.mjs`      |

## 🏗️ Architecture

```mermaid
flowchart LR
  K["Keystroke transaction"] --> P["Paint lane<br/>synchronous & tiny"]
  P --> B["Browser paints frame"]
  B --> Q["Quiet gap / deadline"]
  Q --> D["Derived lane<br/>one frozen snapshot"]
  D --> S["Subscribers & stores"]
  F["flush()<br/>save · sign · navigate"] --> D
```

The source is divided into small layers in `src/`. Imports only go downwards:

```text
errors.ts      KalamError, isKalamError, KalamFailure, failureReporter
contracts.ts   Snapshot, Delivery, Scheduler, EditorLike, KalamOptions, Kalam
scheduler.ts   browserScheduler (frame, timeout, clock)
snapshot.ts    lazy JSON, shared memo values, freezing plain data
validation.ts  editor/options validation and resolved configuration
store.ts       createDraftStore, shareEqual, views and bindings
kalam.ts       createKalam: runtime scheduling, serialized delivery, failure isolation
react.ts       optional React entry (@fhr-den/symlab-kalam/react)
index.ts       public API barrel
```

- **Failure containment:** `onFailure` receives failures from paint/derived/store listeners, normalize/getJSON hooks and schedulers without stopping delivery; `KalamError` reports invalid editor/options/store inputs with stable codes.
- **Immutable shared snapshots:** snapshots, selections, plain JSON and plain memo values are frozen; one JSON read and one memo value are shared per revision.
- **Deterministic scheduling:** `Scheduler` is injected, so tests use virtual frames/timers and clocks. If an injected scheduler fails, the browser scheduler is used as a fallback. `flush()` always delivers pending derived work synchronously and is idempotent.
- **Checks:** `npm run check` runs build, typecheck, lint, import-layer check, format check and the full test suite.

## 📦 Versioning and support

**Version 1.0.0 freezes the public API** exported from the package root and the optional `/react` entry. Deep imports into
`dist/` are internal.

- **Package format:** ESM only (`"type": "module"`), with TypeScript declarations in `dist/`.
- **Runtime dependencies:** none. React 18+ is an optional peer dependency for the `/react` entry; TipTap is not a
  runtime dependency because Kalam accepts a structural `EditorLike` editor.
- **Environment:** Node 22+ for development and CI; modern browsers for the React bindings and editor use.
- **TypeScript:** published declarations are checked with TypeScript 5.9; strict mode is recommended.
- **Semantic Versioning:** patch releases fix bugs/docs without API changes; minor releases add backwards-compatible
  API; breaking changes require a major version and migration notes.
- **Release gate:** CI runs the full check on Node 22 and 24, packs the package, and smoke-tests the packed tarball for
  runtime and TypeScript consumers in a clean project.
- **Security:** report vulnerabilities privately as described in [SECURITY.md](./SECURITY.md).

## 🛠️ Development

```sh
npm install
npm run build
npm test
npm run check
npm run bench
```

`npm run bench` runs the portable micro-benchmarks in `benchmarks/` for draft updates, structural sharing, derived delivery and memoized reads.

## ⚡ Benchmarks

Measured on Node `v24.14.0` (`win32 x64`) with `npm run bench`:

| Benchmark                         |            Result |        Approx. |
| --------------------------------- | ----------------: | -------------: |
| Draft store set (unchanged slice) |   6,724,181 ops/s |     ~149 ns/op |
| Draft store set (changed)         |   8,758,715 ops/s |     ~114 ns/op |
| `shareEqual` on 100-line draft    |      27,954 ops/s |    ~35.8 µs/op |
| Derived delivery, 10 subscribers  | 274,202 batches/s | ~3.65 µs/batch |
| Memoized snapshot read            |  81,671,989 ops/s |    ~12.2 ns/op |
| Memory: 10,000 draft stores       | 8.4 MB heap delta | ~0.86 KB/store |

The derivation benchmark uses the injected virtual scheduler and measures scheduling/delivery overhead, not browser paint timing. Single-run numbers vary with host load.

## 🧭 Repository

Part of the [Symlab](https://github.com/fahara02/Symlab) collection of foundational infrastructure libraries.

## 📄 License

MIT © fahara02. See [LICENSE](./LICENSE).
