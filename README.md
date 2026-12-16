<p align="center">
  <img src="assets/logo.png" alt="Symlab Kalam" width="220" />
</p>

# Symlab Kalam

`@fhr-den/symlab-kalam` is a small TypeScript library for paint-first editors built on ProseMirror/TipTap. It keeps keystrokes on the paint path and defers, coalesces, and shares derived work such as document snapshots and React state updates.

## Highlights

- **Paint first.** Derived subscribers run after the next paint, never inside the transaction's dispatch.
- **Coalesced work.** Typing bursts collapse into one derived run with the latest snapshot.
- **Shared snapshots.** Every subscriber reads the same immutable snapshot and lazy text index for a revision.
- **React binding.** `useKalam`, `useKalamDerived`, `useKalamValue`, and `inTransition` keep derived renders out of the keystroke path.
- **Draft store.** `createDraftStore` and `shareEqual` keep untouched slices and redraw only changed ones.

## Install and build

```sh
npm install
npm run build
npm test
```

## Usage

```ts
import { createKalam } from "@fhr-den/symlab-kalam";

const kalam = createKalam(editor);

const stop = kalam.subscribe("derived", (snapshot) => {
  renderDerivedState(snapshot);
});

// Settle pending derived work before a save, blur, or navigation.
kalam.flush();

stop();
kalam.destroy();
```

The React entry point lives at `@fhr-den/symlab-kalam/react`.

## Repository

Part of the [Symlab](../) collection of foundational infrastructure libraries. See [kalam_plan.md](./kalam_plan.md) for the design notes and performance goal.
