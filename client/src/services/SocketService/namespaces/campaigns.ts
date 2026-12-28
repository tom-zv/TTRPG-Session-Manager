import type { Socket } from "socket.io-client";
import { CampaignSocketEvents, type CurrentEncounterChanged } from "shared/sockets/campaigns/types.js";
import type { SocketAck } from "shared/sockets/types.js";
import { getSocket } from "../socket.js";

const ACK_TIMEOUT_MS = 10_000;
const watchListeners = new Set<(id: number) => void>();

/** Other campaign features share this watch. Never replace it with a second join. */
export function onCampaignWatch(listener: (id: number) => void) {
  watchListeners.add(listener);
  return () => { watchListeners.delete(listener); };
}

/** Waits between a watch that got no reply and the next one. After the last, only a new connection watches again. */
const RETRY_DELAYS_MS = [1_000, 3_000, 10_000, 30_000];
/** The socket holds one watch. An older one that asked again would take it back from the newer campaign. */
let newest: symbol | null = null;

/**
 * Watch one campaign for changes of its current encounter on the `/encounter` socket. `onChange`
 * runs on every change signal and after each watch, however it was answered: a refusal lets the
 * client discover lost access, and a missing reply may have hidden a change. A watch without a
 * reply is sent again a few times. A refused one is not. Returns the cleanup.
 */
export function watchCampaign(campaignId: number, onChange: () => void): () => void {
  const socket: Socket = getSocket("/encounter");
  const self = Symbol();
  newest = self;
  let active = true;
  let asked = 0;
  let again: ReturnType<typeof setTimeout> | undefined;

  const watch = (retries: number) => {
    if (newest !== self) return;
    // A phone that slept wakes with a dead connection before its disconnect is noticed. Socket.IO would keep the
    // request and send it on the reconnect, beside the one sent there. This check also starts the disconnect.
    if (socket.io.engine?._hasPingExpired()) return;
    const mine = asked += 1;
    socket.timeout(ACK_TIMEOUT_MS).emit(
      CampaignSocketEvents.WATCH,
      { campaignId },
      (error: Error | null, ack?: SocketAck) => {
        if (mine !== asked || newest !== self) return;
        const answered = !error && ack;
        if (!answered && retries < RETRY_DELAYS_MS.length) again = setTimeout(watch, RETRY_DELAYS_MS[retries], retries + 1);
        onChange();
        if (answered) for (const listener of watchListeners) listener(campaignId);
      },
    );
  };
  /** Drops the open request and the planned one. */
  const abandon = () => {
    asked += 1;
    clearTimeout(again);
  };
  const handleConnect = () => {
    abandon();
    watch(0);
  };
  const handleChanged = (payload: CurrentEncounterChanged) => {
    if (active && payload?.campaignId === campaignId) onChange();
  };

  socket.on(CampaignSocketEvents.CURRENT_ENCOUNTER_CHANGED, handleChanged);
  socket.on("connect", handleConnect);
  // Socket.IO fails the open request right after this event. The reconnect reads and watches again.
  socket.on("disconnect", abandon);
  if (socket.connected) watch(0);

  return () => {
    active = false;
    abandon();
    socket.off(CampaignSocketEvents.CURRENT_ENCOUNTER_CHANGED, handleChanged);
    socket.off("connect", handleConnect);
    socket.off("disconnect", abandon);
    // An unwatch also cancels the newer watch while the server is still admitting it.
    if (newest !== self) return;
    newest = null;
    if (socket.connected) socket.emit(CampaignSocketEvents.UNWATCH, { campaignId });
  };
}
