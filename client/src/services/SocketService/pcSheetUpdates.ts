import { PcSheetSocketEvents, type PcSheetChanged, type PcSheetWatchAck, type PcSheetWatchRequest } from "shared/sockets/encounters/socketEvents.js";
import { getSocket } from "./socket.js";

let nextWatchId = 0;

export type PcSheetRefreshReason = PcSheetChanged["reason"] | "watch";

export interface PcSheetUpdateCallbacks {
  /** On watch acknowledgement, reload authorized scope before permitting writes. */
  refresh(reason: PcSheetRefreshReason): Promise<unknown>;
  onReadyChange(ready: boolean): void;
  onUnavailable(): void;
  onError(error: unknown): void;
}

interface WatchConnection {
  admitted: boolean;
  refreshing: boolean;
  pending?: PcSheetRefreshReason;
}

/** Subscribe while the sheet scope is mounted. The returned cleanup leaves the shared socket open. */
export function subscribePcSheetUpdates(
  scope: Omit<PcSheetWatchRequest, "watchId">, callbacks: PcSheetUpdateCallbacks,
): () => void {
  const socket = getSocket("/encounter");
  const request: PcSheetWatchRequest = { ...scope, watchId: String(++nextWatchId) };
  let disposed = false;
  let connection: WatchConnection | undefined;
  const isCurrent = (watch: WatchConnection) => !disposed && connection === watch;

  const refresh = async (watch: WatchConnection, reason: PcSheetRefreshReason) => {
    if (reason === "watch" || (watch.pending !== "watch" && (reason === "sheet" || !watch.pending))) watch.pending = reason;
    if (watch.refreshing) return;
    watch.refreshing = true;
    try {
      while (isCurrent(watch) && watch.pending) {
        const next = watch.pending;
        watch.pending = undefined;
        try {
          await callbacks.refresh(next);
          if (isCurrent(watch) && !watch.pending) callbacks.onReadyChange(true);
        } catch (error) {
          if (isCurrent(watch)) {
            callbacks.onReadyChange(false);
            callbacks.onError(error);
          }
        }
      }
    } finally {
      watch.refreshing = false;
    }
  };

  const changed = ({ reason }: PcSheetChanged) => {
    if (connection?.admitted && (reason === "sheet" || reason === "live-vitals")) void refresh(connection, reason);
  };

  const disconnected = () => {
    connection = undefined;
    callbacks.onReadyChange(false);
  };

  const connected = () => {
    const watch: WatchConnection = { admitted: false, refreshing: false };
    connection = watch;
    socket.timeout(10_000).emit(PcSheetSocketEvents.WATCH, request, (error: Error | null, ack?: PcSheetWatchAck) => {
      if (!isCurrent(watch)) return;
      if (error || !ack) {
        callbacks.onError(error ?? new Error("Character watch acknowledgement missing"));
        return;
      }
      if (!ack.success) {
        if (ack.unavailable) callbacks.onUnavailable();
        else callbacks.onError(new Error(ack.error));
        return;
      }
      watch.admitted = true;
      void refresh(watch, "watch");
    });
  };

  socket.on("connect", connected);
  socket.on("disconnect", disconnected);
  socket.on(PcSheetSocketEvents.CHANGED, changed);
  callbacks.onReadyChange(false);
  if (socket.connected) connected();

  return () => {
    if (disposed) return;
    disposed = true;
    socket.off("connect", connected);
    socket.off("disconnect", disconnected);
    socket.off(PcSheetSocketEvents.CHANGED, changed);
    if (socket.connected) socket.emit(PcSheetSocketEvents.UNWATCH, request.watchId);
  };
}
