import type { Socket } from "socket.io-client";

const AGAIN_AFTER_MS = 3000;

/**
 * Keeps the AI socket retrying after the server ended or refused it. Socket.IO retries a transport
 * loss by itself; a client disconnect is ours and stays closed.
 */
export function keepConnected(socket: Socket, onRefused: () => void) {
  let again: ReturnType<typeof setTimeout> | undefined;
  let hasEnded = false;

  const stopTimer = () => {
    clearTimeout(again);
    again = undefined;
  };
  const retry = () => {
    stopTimer();
    if (hasEnded) return;
    again = setTimeout(() => {
      again = undefined;
      if (!hasEnded && !socket.connected && !socket.active) socket.connect();
    }, AGAIN_AFTER_MS);
  };
  const refused = () => {
    onRefused();
    retry();
  };

  const onConnect = () => stopTimer();
  const onDisconnect = (reason: string) => {
    if (reason === "io server disconnect") refused();
  };
  const onConnectError = () => {
    if (!socket.active) refused();
  };

  socket.on("connect", onConnect);
  socket.on("disconnect", onDisconnect);
  socket.on("connect_error", onConnectError);

  return {
    end() {
      hasEnded = true;
      stopTimer();
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("connect_error", onConnectError);
    },
  };
}
