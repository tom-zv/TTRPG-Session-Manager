import { useEffect, useState } from "react";
import { getSocket } from "src/services/SocketService/socket.js";

/** A first connection and a short blip say nothing. */
const SHOW_AFTER_MS = 700;

/** Whether a page that follows `namespace` has been without its connection long enough to say so. */
export function useSocketLost(namespace: string, enabled: boolean): boolean {
  const [lost, setLost] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    const socket = getSocket(namespace);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const disconnected = () => {
      timer ??= setTimeout(() => setLost(true), SHOW_AFTER_MS);
    };
    const connected = () => {
      clearTimeout(timer);
      timer = undefined;
      setLost(false);
    };
    socket.on("connect", connected);
    socket.on("disconnect", disconnected);
    if (!socket.connected) disconnected();
    return () => {
      socket.off("connect", connected);
      socket.off("disconnect", disconnected);
      connected();
    };
  }, [namespace, enabled]);

  return enabled && lost;
}
