/**
 * @module @syncraft-labs/core/types/codec
 *
 * Pluggable storage codec contract used to encode and decode all persisted data
 * (document state, collection entities, outbox, and outbox archive).
 */
export interface StorageCodec {
  /** Stable identifier for the codec implementation. */
  readonly id: string;
  /** Encode a persisted value before it is written to IndexedDB. */
  encode(value: unknown): Promise<unknown> | unknown;
  /** Decode a persisted value read from IndexedDB. */
  decode<T>(raw: unknown): Promise<T> | T;
  /** Clear any internal cached state when the store is purged or destroyed. */
  reset?(): void;
}
