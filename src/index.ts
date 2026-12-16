/**
 * The public API: everything an application needs, grouped by layer.
 *
 *   errors/      KalamError, KalamFailure               typed failures and contained reports
 *   contracts/   Snapshot, Delivery, KalamOptions       shared types for runtime, store and bindings
 *   scheduler/   browserScheduler                       frame, timeout and clock injection
 *   runtime/     createKalam                             attach to an editor, subscribe, flush
 *   store/       createDraftStore, shareEqual            state owned outside React
 *
 * The React bindings live in the separate `@fhr-den/symlab-kalam/react` entry.
 */

export {
  isKalamError,
  KalamError,
  type KalamErrorCode,
  type KalamErrorDetails,
  type KalamFailure,
  type KalamFailurePhase,
} from "./errors.js";
export type {
  Delivery,
  EditorLike,
  Kalam,
  KalamOptions,
  Priority,
  Scheduler,
  Snapshot,
  StoreLike,
  SubscribeOptions,
} from "./contracts.js";
export { browserScheduler } from "./scheduler.js";
export { createKalam } from "./kalam.js";
export {
  createDraftStore,
  shareEqual,
  type DraftListener,
  type DraftReader,
  type DraftStore,
  type DraftStoreOptions,
  type ShareOptions,
} from "./store.js";
