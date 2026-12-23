const listeners = new Set<() => void>();

/** Runs `listener` whenever the server refuses this device's session. Returns the unsubscribe. */
export function onSessionRefused(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * The server refused the session of a request or a socket, for example after a password change on
 * another device. The refusal may be about an older session, so listeners check the stored one again.
 */
export function reportSessionRefused(): void {
  for (const listener of [...listeners]) listener();
}
