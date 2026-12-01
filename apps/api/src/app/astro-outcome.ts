/** Why a use case could not answer. The route maps it to a status: 404, 422 and 502. */
export type FailureKind = 'not-found' | 'invalid' | 'unavailable'

export type Failure<K extends FailureKind = FailureKind> = { kind: K; message: string }

/** A value or a typed error: what a use case returns instead of calling `status()`. */
export type Outcome<T, K extends FailureKind = FailureKind> =
  | { ok: true; value: T }
  | { ok: false; failure: Failure<K> }

export function ok<T>(value: T): { ok: true; value: T } {
  return { ok: true, value }
}

export function fail<K extends FailureKind>(
  kind: K,
  message: string,
): { ok: false; failure: Failure<K> } {
  return { ok: false, failure: { kind, message } }
}
