# Contributing

Thanks for improving Symlab Kalam.

## Development setup

Use Node 22 or newer and install the locked dependencies:

```sh
npm ci
npm run check
```

`npm run check` builds the package, typechecks the source and public declarations, lints readability and JSDoc rules,
checks import layers and cycles, checks formatting, and runs the full test suite including the real-browser React
binding tests.

## Changes

- Keep the public API in `src/index.ts` (and the React entry in `src/react.ts`); internal modules keep imports in the
  documented downward layers.
- Keep code readable: small functions, flat control flow, full names, documented exports, no `any` or unexplained
  non-null assertions.
- Add or update tests for behavior changes:
  - `test/guarantees.test.mjs` for serialized delivery, failure containment, fallback, and atomic stores
  - `test/robustness.test.mjs` for adversarial host/option/scheduler/listener behavior
  - `test/types.test.ts` for public type contracts
  - `test/public-api.test.mjs` for the frozen v1 runtime surface
- Update `CHANGELOG.md` for user-visible changes.
- Do not commit generated files (`dist/`), local `private/` notes, or harness output.

## Release checklist

1. Update the version and `CHANGELOG.md`.
2. Run `npm run check` and `npm pack --dry-run`.
3. Verify the packed tarball in a clean consumer project at runtime and with TypeScript.
4. Tag the release (`vX.Y.Z`) and publish to npm with public access.
