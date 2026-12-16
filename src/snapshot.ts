/** Snapshot data, lazy JSON and shared memo values. */
import type { Snapshot } from "./contracts.js";
import type { KalamFailure } from "./errors.js";

/** Internal per-document data shared by every view of one revision. */
export interface SnapshotData<J> {
  readonly revision: number;
  readonly doc: object;
  json(): J;
  readonly memos: Map<string, unknown>;
}

/** Receives failures contained while reading or normalizing a document. */
export type FailureReporter = (failure: KalamFailure) => void;

/** Inputs for one document revision's shared snapshot data. */
export interface SnapshotRead<J> {
  readonly doc: object;
  readonly revision: number;
  readonly read: () => unknown;
  readonly normalize: ((raw: unknown) => J) | undefined;
  readonly report: FailureReporter;
}

function isPlainContainer(value: object): boolean {
  if (Array.isArray(value)) return true;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Freezes plain objects and arrays recursively, stopping at frozen or foreign values and cycles. */
export function freezeShared<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value) || !isPlainContainer(value) || Object.isFrozen(value)) return value;
  seen.add(value);
  const record = value as Record<string, unknown>;
  for (const child of Object.values(record)) freezeShared(child, seen);
  return Object.freeze(value);
}

/** Reads one document's JSON once, containing host and normalize failures. */
function readJson<J>(read: () => unknown, normalize: ((raw: unknown) => J) | undefined, report: FailureReporter): J {
  let raw: unknown;
  try {
    raw = read();
  } catch (error) {
    report({ phase: "host", error });
    raw = undefined;
  }
  if (!normalize) return freezeShared(raw as J);
  try {
    return freezeShared(normalize(raw));
  } catch (error) {
    report({ phase: "normalize", error });
    return freezeShared(raw as J);
  }
}

/** Creates the internal data for one document revision. */
export function newData<J>({ doc, revision, read, normalize, report }: SnapshotRead<J>): SnapshotData<J> {
  let json: { value: J } | undefined;
  return {
    revision,
    doc,
    memos: new Map(),
    json: () => (json ??= { value: readJson(read, normalize, report) }).value,
  };
}

/** Creates a frozen public snapshot view over one revision and selection. */
export function view<J>(data: SnapshotData<J>, selection: { readonly from: number; readonly to: number }): Snapshot<J> {
  const frozenSelection = Object.freeze({ from: selection.from, to: selection.to });
  const snapshot: Snapshot<J> = {
    revision: data.revision,
    doc: data.doc,
    get json() {
      return data.json();
    },
    selection: frozenSelection,
    memo<T>(key: string, derive: (snapshot: Snapshot<J>) => T): T {
      if (!data.memos.has(key)) data.memos.set(key, freezeShared(derive(snapshot)));
      return data.memos.get(key) as T;
    },
  };
  return Object.freeze(snapshot);
}
