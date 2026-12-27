<p align="center">
  <img src="assets/logo.png" alt="Symlab Kalam" width="200" />
</p>

<h1 align="center">Symlab Kalam</h1>

<p align="center"><strong>Your editor paints the letter first. Everything else waits its turn.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@fhr-den/symlab-kalam"><img src="https://img.shields.io/npm/v/@fhr-den/symlab-kalam?color=0086b3" alt="npm version" /></a>
  <a href="https://fahara02.github.io/symlab-kalam/"><img src="https://img.shields.io/badge/lab-The%20Late%20Edition-c9186a" alt="Live lab: The Late Edition" /></a>
  <img src="https://img.shields.io/badge/runtime%20dependencies-0-17191a" alt="No runtime dependencies" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-17191a" alt="MIT license" /></a>
</p>

You add a word count to your TipTap editor. Then an outline, a validator, a live preview. Each one listens for
changes, each one reads the whole document, and one day typing feels like wading.

The work is not wrong. It is running at the wrong moment: between the key and the letter. Kalam moves it to just after
the letter is on screen, runs it once for a burst of typing instead of once per key, and gives every listener the same
single read of the document.

## The Late Edition

<a href="https://fahara02.github.io/symlab-kalam/">
  <img src="assets/lab-preview.jpg" alt="The Late Edition: copy typed on yellow paper on the left, typeset live as a broadsheet, a tabloid and a pocket edition on the right" width="100%" />
</a>

**[Open the lab](https://fahara02.github.io/symlab-kalam/)** and write for a newspaper. Three presses typeset your story
as you type, trying every type size until it fits the page. That is about 20 to 40 ms of honest work, far too much for
one keystroke. Then:

- **Switch Kalam off** and feel the same presses run inside each key.
- **Press “Time it both ways.”** A typist adds one line at 150 words a minute, twice. In three runs in headless Chromium
  on the author's laptop, a letter typically took 230 to 520 ms to appear without Kalam, and 23 to 37 ms with it. The
  page measures yours.
- **Jam a press.** It throws; the other two still print.
- **File the story in mid-sentence.** `flush()` makes the page catch up before the copy leaves.

## Use it

```sh
npm install @fhr-den/symlab-kalam
```

```ts
import { createKalam } from "@fhr-den/symlab-kalam";

const kalam = createKalam(editor); // a TipTap editor, or anything shaped like one

const stop = kalam.subscribe("derived", (snapshot) => {
  const words = snapshot.memo("words", ({ json }) => countWords(json));
  showCount(words);
});

saveButton.onclick = () => {
  const { json } = kalam.flush(); // run whatever is waiting, now
  save(json); // so the save has the last keystroke
};

// When the editor goes away:
stop();
kalam.destroy();
```

> [!IMPORTANT]
> Call `flush()` before anything that leaves the editor: save, sign, submit, navigate. It is the one rule to remember.

## Rust and Dart

The scheduler is also a Rust core, for editors outside the browser:

| Package                           | What it is                                                                                                                                         |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`kalam-core`](crates/kalam-core) | When derived work runs: after the paint, once per burst, by priority, in slices, with timings per listener. A pure state machine, no dependencies. |
| [`kalam-ffi`](crates/kalam-ffi)   | Its C ABI, also exported from WebAssembly.                                                                                                         |
| [`symlab_kalam`](dart)            | The Dart package over it: Flutter on every platform, web included. Listeners stay Dart.                                                            |

## What happens to a keystroke

```mermaid
sequenceDiagram
  participant You
  participant Editor
  participant Browser
  participant Kalam
  You->>Editor: press a key
  Editor->>Kalam: transaction
  Kalam->>Kalam: "paint" listeners run now (keep them tiny)
  Browser->>You: the letter appears
  Note over Kalam: wait for a 50 ms pause, or 150 ms at most
  Kalam->>Kalam: "derived" listeners run once, sharing one snapshot
```

| You type                        | “derived” listeners run                                        |
| ------------------------------- | -------------------------------------------------------------- |
| one letter, then stop           | once, 50 ms later                                              |
| ten letters quickly             | about every 150 ms while you type, then once after the last    |
| a letter, and save 10 ms later  | once, at the save, because the save called `flush()`           |
| nothing, but move the selection | only listeners that asked: `subscribe(…, { selection: true })` |

Every listener in a run gets the same frozen `snapshot`: the document, its JSON (read once, when first asked for), the
selection, and `memo`, which computes a value once for all of them: `memo(countWords)`, or `memo("words", …)` when the
function is written inline.

If the listeners together take longer than `sliceMs`, Kalam stops between two of them to let the browser take a key.
When you press one, the rest wait for the next run, and go first in it.

## Options

```ts
createKalam(editor, {
  quietMs: 50, // the pause that starts derived work
  deadlineMs: 150, // the longest it waits while you keep typing
  sliceMs: 8, // after this long, let the browser breathe before the next listener
  normalize: (raw) => toMyDocument(raw), // shapes the JSON once, before anyone sees it
  onFailure: ({ phase, error }) => log(phase, error), // a listener threw; the rest still ran
  scheduler, // frames, timers and a clock: replace them in tests
});
```

Options are read when Kalam attaches. Changing them later does nothing.

## React

```tsx
import { useKalam, useKalamValue } from "@fhr-den/symlab-kalam/react";

function WordCount({ editor }) {
  const kalam = useKalam(editor);
  const words = useKalamValue(kalam, (snapshot) => countWords(snapshot.json), { initial: 0 });
  return <output>{words} words</output>;
}
```

Scheduled updates arrive inside `startTransition`, so React drops a slow render when the next key comes.

For a draft that saves must trust, keep it outside React. React state can lag behind the editor; a draft store cannot:

```tsx
import { createDraftStore, shareEqual } from "@fhr-den/symlab-kalam";
import { useDraftStore } from "@fhr-den/symlab-kalam/react";

const draft = createDraftStore({ initial: emptyNote, share: shareEqual });
draft.bind(kalam, (_current, snapshot) => toNote(snapshot.json));

const title = useDraftStore(draft, (note) => note.title); // redraws only when the title changes
save(draft.get()); // always the latest value, whatever React has drawn
```

`shareEqual` keeps every part that did not change as the same object, so `memo` components skip it. For lists that are
reordered, tell it what makes an item the same one:

```ts
share: (current, next) => shareEqual(current, next, { key: (line) => line.id });
```

## When something breaks

Give Kalam a bad argument and it throws a `KalamError` at once, with a `code`: `INVALID_EDITOR`, `INVALID_OPTIONS`,
`INVALID_DELIVERY` or `INVALID_STORE`.

After that, nothing your listeners do gets out. A throw is caught, reported to `onFailure` with its `phase` and
`revision`, and the next listener runs. Set `onFailure`: without it, failures are silent.

If `normalize` throws, listeners keep getting the last document that worked. If the editor cannot be read, Kalam tries
again a few times.

<details>
<summary><b>The six Symlab guarantees, and the test file that attacks each one</b></summary>

| Guarantee                | What Kalam does                                                                  | Attacked in                                                                   |
| ------------------------ | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Nothing throws           | Faults in listeners, hooks, the editor and the scheduler end in `onFailure`      | [`nothing-throws`](test/guarantees/nothing-throws.test.mjs)                   |
| Always keeps working     | The next key and the next `flush()` run normally; a broken scheduler is replaced | [`keeps-working`](test/guarantees/keeps-working.test.mjs)                     |
| Action faults don't halt | One bad listener does not stop its neighbours                                    | [`action-faults-dont-halt`](test/guarantees/action-faults-dont-halt.test.mjs) |
| Atomic                   | One frozen snapshot per run; a `store.set` that throws leaves the old value      | [`atomic`](test/guarantees/atomic.test.mjs)                                   |
| Idempotent               | `flush`, `destroy` and unsubscribe can be repeated safely                        | [`idempotent`](test/guarantees/idempotent.test.mjs)                           |
| One step at a time       | A `flush()` inside a listener cannot start a second run on top of the first      | [`one-step-at-a-time`](test/guarantees/one-step-at-a-time.test.mjs)           |

</details>

## What it will not do

- **Make slow work fast.** Kalam chooses the moment, and can pause between listeners, but not inside one. A listener that
  takes 60 ms still holds the page for 60 ms.
- **Paint in a hidden tab.** Derived work runs there, but browsers slow the timers of hidden tabs, so it can be a second
  or more late. Call `flush()` on `visibilitychange` if that matters.
- **Manage your app's state,** undo history or collaboration.

## How fast is Kalam itself?

Node 24.14 on Windows, one run of `npm run bench`. This is Kalam's own cost, with no browser painting.

| Operation                            | Cost    |
| ------------------------------------ | ------- |
| Read a memo that is already computed | 12 ns   |
| Set a draft store                    | 114 ns  |
| Deliver one run to 10 listeners      | 3.65 µs |
| `shareEqual` on a 100-line draft     | 35.8 µs |
| Memory for one draft store           | 0.86 KB |

## Good to know

- ES modules only, with types. Node 22+ for development. React 18+ is an optional peer, used only by `/react`.
- TipTap is not a dependency: Kalam uses `state`, `on`, `off` and `getJSON`, and accepts any object that has them. The
  [Symlab game](https://fahara02.github.io/Symlab/) attaches it to a plain `<textarea>`.
- The public API follows Semantic Versioning; [CHANGELOG.md](./CHANGELOG.md) says what changed. Anything imported from inside `dist/` is private.
- The source is nine small files in [`src/`](src). Start with [`kalam.ts`](src/kalam.ts).

To work on it: `npm install`, then `npm run check` for everything CI runs, or `npm run lab:build` and serve
`example/lab/` for the lab. See [CONTRIBUTING.md](./CONTRIBUTING.md), and [SECURITY.md](./SECURITY.md) to report a
vulnerability.

Part of [Symlab](https://github.com/fahara02/Symlab). MIT © fahara02, see [LICENSE](./LICENSE).
