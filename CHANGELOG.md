# Changelog

All notable changes to `@fhr-den/symlab-kalam` are documented here. The project follows
[Semantic Versioning](https://semver.org/).

## [1.1.0] - 2026-12-17

### Added

- Long runs are cut into slices: after `sliceMs` (default 8) Kalam lets the browser take a key before the next listener.
  Both sides of a pause see the same snapshot. `flush()` never pauses.
- `memo(derive)` uses the function itself as the key. Two different functions under one text key are reported.
- `shareEqual(previous, next, { key: (item) => item.id })` matches array items by key. Without it, one insert or removal
  no longer makes every later item look changed.
- `Scheduler.yield` is optional, for schedulers of your own.

### Fixed

- Derived work runs in a hidden tab, shortly after `deadlineMs`, instead of waiting for a frame that never comes.
- `flush()` makes `useKalamValue` draw the latest value even while React is still drawing it as a transition.
- If reading the editor fails for a moment, the waiting work is tried again instead of being dropped.
- `revision` counts document changes, as documented, not documents that were read.
- A view of a draft store tells its listeners only when its part changed.

### Changed

- When `normalize` throws, listeners get the last document that normalized, not the raw JSON. If there is none yet, the
  run is skipped and reported.
- Listeners that have waited longest run first. With equal waits they run in the order they subscribed, as before.
- With a `normalize`, the document's JSON is read before each run, even if no listener asks for it.

## [1.0.0] - 2026-12-16

### Added

- Stable v1 public API: `createKalam`, `createDraftStore`, `shareEqual`, `KalamError`, `isKalamError`,
  `browserScheduler`, and the optional React entry at `@fhr-den/symlab-kalam/react`.
- Public runtime API freeze tests for the main and React entries.
- Guarantee tests for serialized delivery, reentrant `flush()`, transaction-during-delivery, scheduler fallback,
  host snapshot failure containment, atomic store updates, and structured failure context.
- MIT license and `license` package metadata.
- `CHANGELOG.md`, `SECURITY.md`, `CONTRIBUTING.md`, and README versioning/support/error/guarantee documentation.
- CI on Node 22 and 24 with Playwright Chromium, full `npm run check`, and packed-tarball runtime/type smoke tests.

### Changed

- Failure reports now include optional `revision`, `flushed`, and `option` context; `KalamError` is branded for
  `isKalamError` and carries its `cause`.
- Derived delivery is single-flight: `flush()` called inside a listener cannot re-enter or deliver an entry twice.
- Injected scheduler faults are reported and fall back to the browser scheduler so pending work still runs.
- Snapshot construction failures are contained and fall back to the last good snapshot when available.
- Package metadata adds repository/homepage/bugs already present, plus keywords, engines, and `sideEffects: false`.

### Internal

- Extracted editor/option validation into `src/validation.ts` with the same downward layer discipline.
- Plain JSON and memo freezing is resilient to hostile objects; lazy JSON reading is failure-contained.

## [0.3.0] - 2026-12-16

### Added

- Layered architecture: errors, contracts, scheduler, snapshot, store, runtime, React entry.
- Typed `KalamError` and contained failure reporting through `onFailure`.
- Frozen snapshots, selection, plain JSON and plain memo values; cycle-safe `shareEqual`.
- Robustness and type tests, strict TypeScript settings, ESLint/Prettier/import checks, and CI.

## [0.2.1] - 2026-12-16

### Changed

- Initial public scoped release as `@fhr-den/symlab-kalam`.
- Paint-first keystroke scheduling, derived coalescing, draft store, and React bindings.
