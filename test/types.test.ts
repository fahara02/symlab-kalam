/** Compile-time contract checks for the published declarations. Run with `npm run typecheck`. */
import type {
  Delivery,
  DraftStoreOptions,
  EditorLike,
  Kalam,
  KalamFailure,
  KalamOptions,
  Priority,
  Scheduler,
  Snapshot,
} from "../dist/index.js";
import { isKalamError, KalamError, shareEqual } from "../dist/index.js";
import { useKalamDerived, useKalamValue } from "../dist/react.js";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

export type DeliveryFlushedIsBoolean = Expect<Equal<Delivery["flushed"], boolean>>;
export type PriorityUnion = Expect<Equal<Priority, "paint" | "derived">>;
export type SnapshotJsonCarriesType = Expect<Equal<Snapshot<{ title: string }>["json"], { title: string }>>;
export type FailurePhaseIsReported = Expect<
  Equal<KalamFailure["phase"], "paint" | "derived" | "store" | "normalize" | "scheduler" | "host">
>;
export type FailureHasRevision = Expect<Equal<KalamFailure["revision"], number | undefined>>;
export type FailureHasFlushed = Expect<Equal<KalamFailure["flushed"], boolean | undefined>>;
export type FailureHasOption = Expect<Equal<KalamFailure["option"], string | undefined>>;

declare const caught: unknown;
if (isKalamError(caught)) {
  const code: KalamError["code"] = caught.code;
  const cause: unknown = caught.cause;
  void code;
  void cause;
}
new KalamError("INVALID_OPTIONS", "message", { option: "quietMs", cause: caught });

declare const editor: EditorLike;
declare const kalam: Kalam<{ title: string }>;
declare const scheduler: Scheduler;

const options: KalamOptions<{ title: string }> = {
  scheduler,
  quietMs: 10,
  deadlineMs: 100,
  sliceMs: 8,
  normalize: (raw) => ({ title: String(raw) }),
  onFailure: (failure) => void failure.phase,
};
void options;

const snapshot: Snapshot<{ title: string }> = kalam.snapshot();
const title: string = snapshot.json.title;
const revision: number = snapshot.revision;
const memoByFunction: number = snapshot.memo((current) => current.json.title.length);
const memoByKey: number = snapshot.memo("title", (current) => current.json.title.length);
void title;
void revision;
void memoByFunction;
void memoByKey;

const unsubscribe: () => void = kalam.subscribe("derived", (current, delivery) => {
  const seenTitle: string = current.json.title;
  const flushed: boolean = delivery.flushed;
  void seenTitle;
  void flushed;
});
void unsubscribe;
kalam.subscribe("paint", (transaction) => void transaction.docChanged);
void kalam.flush();
void kalam.pending();
void kalam.bindStore({ flush: () => undefined });
kalam.destroy();
void editor;

const storeOptions: DraftStoreOptions<{ title: string }, { title: string }> = {
  initial: { title: "a" },
  kalam,
  lift: (_current, current) => ({ title: current.json.title }),
  share: (current, next) => next,
  onFailure: (failure) => void failure,
};
void storeOptions;

// @ts-expect-error an unknown priority is not a Kalam lane
kalam.subscribe("other", () => undefined);

// @ts-expect-error the derived listener's snapshot carries the generic JSON type
kalam.subscribe("derived", (current) => void (current.json.missing as never));

const badDelivery: Delivery = { flushed: false };
// @ts-expect-error Delivery.flushed is readonly
badDelivery.flushed = true;

// @ts-expect-error initial is required when creating a draft store
const badStore: DraftStoreOptions<string> = { share: (current) => current };
void badStore;

// @ts-expect-error normalize must return the declared JSON type
const badOptions: KalamOptions<{ title: string }> = { normalize: () => 42 };
void badOptions;

declare const selected: string;
useKalamDerived(kalam, (current) => void current.json.title);
useKalamValue(kalam, (current) => current.json.title, { initial: selected });

const shared = shareEqual(
  { lines: [{ id: "a", dose: "1" }] },
  { lines: [{ id: "a", dose: "2" }] },
  { key: (item) => item.id },
);
const lineId: string = shared.lines[0].id;
void lineId;
