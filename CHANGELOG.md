# Changelog

All notable changes to `@fhr-den/symlab-kalam` are documented here. The project follows
[Semantic Versioning](https://semver.org/).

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
