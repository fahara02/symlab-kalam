/** Snapshot data, lazy JSON and shared memo values. */
import type { Snapshot } from "./contracts.js";
import type { KalamFailure } from "./errors.js";

/** The last document that normalized successfully, shared across revisions. */
export interface NormalizedCache<J> {
  value: J | undefined;
  has: boolean;
}

/** One memoized derivation and the function that produced it. */
export interface MemoSlot {
  readonly value: unknown;
  readonly derive: unknown;
  warned: boolean;
}

/** Internal per-document data shared by every view of one revision. */
export interface SnapshotData<J> {
  readonly revision: number;
  readonly doc: object;
  json(): J;
  /** False when normalize failed and no earlier document had normalized. */
  valid(): boolean;
  readonly report: FailureReporter;
  readonly memos: Map<unknown, MemoSlot>;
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
  readonly cache: NormalizedCache<J>;
}

type JsonReadInput<J> = Pick<SnapshotRead<J>, "read" | "normalize" | "report" | "revision" | "cache">;

interface JsonRead<J> {
  readonly value: J;
  readonly usable: boolean;
}

function isPlainContainer(value: object): boolean {
  if (Array.isArray(value)) return true;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canFreeze(value: unknown, seen: WeakSet<object>): value is object {
  if (typeof value !== "object" || value === null) return false;
  if (seen.has(value) || !isPlainContainer(value)) return false;
  return !Object.isFrozen(value);
}

/** Freezes plain objects and arrays recursively, stopping at frozen or foreign values and cycles. */
export function freezeShared<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (!canFreeze(value, seen)) return value;
  try {
    seen.add(value);
    const record = value as Record<string, unknown>;
    for (const child of Object.values(record)) freezeShared(child, seen);
    return Object.freeze(value);
  } catch {
    return value;
  }
}

/** Reads one document's JSON once, falling back to the last normalized document on failure. */
function readJson<J>({ read, normalize, report, revision, cache }: JsonReadInput<J>): JsonRead<J> {
  let raw: unknown;
  try {
    raw = read();
  } catch (error) {
    report({ phase: "host", error, revision });
    raw = undefined;
  }
  if (!normalize) return { value: freezeShared(raw as J), usable: true };
  try {
    const value = freezeShared(normalize(raw));
    cache.value = value;
    cache.has = true;
    return { value, usable: true };
  } catch (error) {
    report({ phase: "normalize", error, revision });
  }
  if (cache.has) return { value: cache.value as J, usable: true };
  return { value: undefined as J, usable: false };
}

/** Creates the internal data for one document revision. */
export function newData<J>({ doc, revision, read, normalize, report, cache }: SnapshotRead<J>): SnapshotData<J> {
  let json: JsonRead<J> | undefined;
  const ensure = (): JsonRead<J> => (json ??= readJson({ read, normalize, report, revision, cache }));
  return {
    revision,
    doc,
    report,
    memos: new Map(),
    json: () => ensure().value,
    valid: () => (normalize ? ensure().usable : true),
  };
}

function warnCollision<J>(
  data: SnapshotData<J>,
  key: unknown,
  derive: (snapshot: Snapshot<J>) => unknown,
  existing: MemoSlot,
): void {
  if (existing.derive === derive || existing.warned || typeof key !== "string") return;
  // An inline function is a new one on every call, so compare what it says, not which one it is.
  if (String(existing.derive) === String(derive)) return;
  existing.warned = true;
  const error = new Error(`memo key "${key}" was used with two different derive functions.`);
  data.report({ phase: "derived", error, revision: data.revision, option: "memo" });
}

function memoValue<J, T>(
  data: SnapshotData<J>,
  snapshot: Snapshot<J>,
  keyOrDerive: string | ((snapshot: Snapshot<J>) => T),
  maybeDerive?: (snapshot: Snapshot<J>) => T,
): T {
  const derive = typeof keyOrDerive === "function" ? keyOrDerive : maybeDerive;
  if (typeof derive !== "function") throw new TypeError("Snapshot.memo requires a derive function.");
  const key: unknown = keyOrDerive;
  const existing = data.memos.get(key);
  if (existing) {
    warnCollision(data, key, derive, existing);
    return existing.value as T;
  }
  const value = freezeShared(derive(snapshot));
  data.memos.set(key, { value, derive, warned: false });
  return value;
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
    memo<T>(keyOrDerive: string | ((snapshot: Snapshot<J>) => T), maybeDerive?: (snapshot: Snapshot<J>) => T): T {
      return memoValue(data, snapshot, keyOrDerive, maybeDerive);
    },
  };
  return Object.freeze(snapshot);
}
