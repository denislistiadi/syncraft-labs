import { assertNoCycles, deepFreeze, isDevMode, validateStateShape } from "../guards/index.js";

export function createBroadcaster<T>(
  storageKey: string,
  setState: (s: T | undefined) => void,
  notify: (s: T | undefined) => void,
  onPurge?: () => void,
  isPurging?: () => boolean,
): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  const channel = new BroadcastChannel(`syncraft-${storageKey}`);
  channel.onmessage = (event) => {
    if (event.data?.type === "SYNCRAFT_STATE_UPDATE") {
      if (isPurging?.()) return;
      const snapshot = event.data.snapshot as T | undefined;
      if (snapshot !== undefined && isDevMode()) {
        assertNoCycles(snapshot, `BroadcastChannel sync for store "${storageKey}"`);
        validateStateShape(snapshot, `BroadcastChannel sync for store "${storageKey}"`);
      }
      const next = snapshot !== undefined && isDevMode() ? deepFreeze(snapshot) : snapshot;
      setState(next);
      // Forward `undefined` as well so a tab that logged out or purged clears
      // the state exposed to its own UI instead of showing stale data.
      notify(next);
    } else if (event.data?.type === "SYNCRAFT_PURGE_REQUEST") {
      onPurge?.();
    }
  };
  return channel;
}
