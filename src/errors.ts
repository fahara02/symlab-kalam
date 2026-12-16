/** Typed errors and failure reports for Kalam. */

/** Which part of Kalam produced a failure. */
export type KalamFailurePhase = "paint" | "derived" | "store" | "normalize" | "scheduler" | "host";

/** A failure that Kalam contained so the rest of the library could continue. */
export interface KalamFailure {
  /** Where the failure happened. */
  readonly phase: KalamFailurePhase;
  /** The thrown value, unchanged. */
  readonly error: unknown;
  /** Document revision when the failure occurred, when known. */
  readonly revision?: number;
  /** For derived failures: whether the delivery was a flush. */
  readonly flushed?: boolean;
  /** The option or argument related to the failure, when known. */
  readonly option?: string;
}

/** Stable codes for mistakes Kalam reports directly. */
export type KalamErrorCode = "INVALID_EDITOR" | "INVALID_OPTIONS" | "INVALID_DELIVERY" | "INVALID_STORE";

/** Extra context attached to a KalamError. */
export interface KalamErrorDetails {
  /** The option or argument that was wrong. */
  readonly option?: string;
  /** The underlying error, if any. */
  readonly cause?: unknown;
}

const libraryErrors = new WeakSet<Error>();

/** Wraps an optional failure hook so a throwing hook never breaks Kalam or a store. */
export function failureReporter(
  onFailure: ((failure: KalamFailure) => void) | undefined,
): (failure: KalamFailure) => void {
  if (!onFailure) return () => undefined;
  return (failure) => {
    try {
      onFailure(Object.freeze({ ...failure }));
    } catch {
      return;
    }
  };
}

/** An error raised by Kalam when a caller or host breaks a contract. */
export class KalamError extends Error {
  readonly code: KalamErrorCode;
  readonly option: string | undefined;
  override readonly cause: unknown;

  constructor(code: KalamErrorCode, message: string, details: KalamErrorDetails = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = "KalamError";
    this.code = code;
    this.option = details.option;
    this.cause = details.cause;
    libraryErrors.add(this);
  }
}

/** Tells Kalam's own errors apart from errors thrown by callers or their editor. */
export function isKalamError(error: unknown): error is KalamError {
  return error instanceof Error && libraryErrors.has(error);
}
