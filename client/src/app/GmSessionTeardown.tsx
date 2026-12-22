import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { endGmAudioSession } from "src/pages/SoundManager/services/AudioService/session.js";
import { useAuth } from "./contexts/AuthContext.js";

let endSession: typeof endGmAudioSession | undefined;

// Both Sound Manager and Notes can start playback. Load cleanup alongside either one
// so logout never needs to wait for a network request, even if the other section failed.
export async function withAudioSession<T>(section: Promise<T>): Promise<T> {
  const [loaded, session] = await Promise.all([
    section,
    import("src/pages/SoundManager/services/AudioService/session.js"),
  ]);
  endSession = session.endGmAudioSession;
  return loaded;
}

/** Audio lives outside React. End it when the GM leaves, including while logout is pending. */
export function GmSessionTeardown(): null {
  const { currentUser, isLoading } = useAuth();
  const gmUserId = !isLoading && currentUser?.isGm ? currentUser.id : null;
  const queryClient = useQueryClient();
  const previous = useRef<number | null>(null);

  useEffect(() => {
    if (previous.current !== null && previous.current !== gmUserId) endSession?.(queryClient);
    previous.current = gmUserId;
  }, [gmUserId, queryClient]);

  return null;
}
