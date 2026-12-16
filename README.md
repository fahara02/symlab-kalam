<p align="center">
  <img src="assets/logo.png" alt="Symlab Kalam" width="240" />
</p>

<h1 align="center">Symlab Kalam</h1>

<p align="center">
  <strong>Paint-first keystroke scheduling for ProseMirror/TipTap editors.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@fhr-den/symlab-kalam"><img src="https://img.shields.io/npm/v/@fhr-den/symlab-kalam?style=for-the-badge&color=0bb5e0" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/prosemirror%20%2F%20tiptap-3.31-0f2f56?style=for-the-badge" alt="ProseMirror / TipTap" />
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
</p>

`@fhr-den/symlab-kalam` is a small TypeScript library for paint-first editors built on ProseMirror/TipTap. It keeps keystrokes on the paint path and defers, coalesces, and shares derived work such as document snapshots and React state updates.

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

The React entry point lives at `@fhr-den/symlab-kalam/react`:

```ts
import { useKalam, useKalamDerived, useKalamValue, inTransition } from "@fhr-den/symlab-kalam/react";
```

## Highlights

- **Paint first.** Derived subscribers run after the next paint, never inside the transaction's dispatch.
- **Coalesced work.** Typing bursts collapse into one derived run with the latest snapshot.
- **Shared snapshots.** Every subscriber reads the same immutable snapshot and lazy text index for a revision.
- **React binding.** `useKalam`, `useKalamDerived`, `useKalamValue`, and `inTransition` keep derived renders out of the keystroke path.
- **Draft store.** `createDraftStore` and `shareEqual` keep untouched slices and redraw only changed ones.

## Architecture

The source is divided into small layers in `src/`. Imports only go downwards:

```text
errors.ts      KalamError, KalamFailure, failureReporter
contracts.ts   Snapshot, Delivery, Scheduler, EditorLike, KalamOptions, Kalam
scheduler.ts   browserScheduler (frame, timeout, clock)
snapshot.ts    lazy JSON, shared memo values, freezing plain data
store.ts       createDraftStore, shareEqual, views and bindings
kalam.ts       createKalam: validation, delivery scheduling, failure isolation
react.ts       optional React entry (@fhr-den/symlab-kalam/react)
index.ts       public API barrel
```

- **Failure containment:** `onFailure` receives failures from paint/derived/store listeners, normalize/getJSON hooks and schedulers without stopping delivery; `KalamError` reports invalid editor/options/store inputs with stable codes.
- **Immutable shared snapshots:** snapshots, selections, plain JSON and plain memo values are frozen; one JSON read and one memo value are shared per revision.
- **Deterministic scheduling:** `Scheduler` is injected, so tests use virtual frames/timers and clocks. `flush()` always delivers pending derived work synchronously and is idempotent.
- **Checks:** `npm run check` runs build, typecheck, lint, import-layer check, format check and the full test suite.

## Development

```sh
npm install
npm run build
npm test
npm run check
```

## Repository

Part of the [Symlab](https://github.com/fahara02/Symlab) collection of foundational infrastructure libraries. See [kalam_plan.md](./kalam_plan.md) for the design notes and performance goal.
