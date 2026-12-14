import { AnyDownloadFileDTO } from "shared/DTO/audio/files.js";
import {
  DownloadEventType,
  DownloadItemErrorDTO,
  DownloadJobErrorDTO,
  DownloadJobStateDTO,
  DownloadMetadataDTO,
  DownloadProgressDTO,
} from "shared/DTO/downloadEvents.js";
import { SocketEvent } from "shared/sockets/types.js";
import type { Socket } from "socket.io-client";
import { AudioEventTypes, DOWNLOAD_NAMESPACE, disconnectSocket, getDownloadSocket } from "../SocketService/index.js";

const DOWNLOAD_EVENTS = [AudioEventTypes.FILE_DOWNLOAD_STATUS, AudioEventTypes.FILE_METADATA_FETCHED];

// Union type of all possible download event payloads
export type AnyDownloadPayload =
  | DownloadProgressDTO<AnyDownloadFileDTO>
  | DownloadItemErrorDTO<AnyDownloadFileDTO>
  | DownloadJobErrorDTO<AnyDownloadFileDTO>
  | DownloadMetadataDTO<AnyDownloadFileDTO>
  | DownloadJobStateDTO<AnyDownloadFileDTO>;

// Subscriber callback type
type DownloadListener = (
  event: SocketEvent<DownloadEventType, AnyDownloadPayload>
) => void;

// Subscriber with filters
type Subscriber = {
  callback: DownloadListener;
  eventType?: DownloadEventType;
  downloadType?: "audio" | "image" | "document";
};

/** How long to wait before trying again once the socket has used up its automatic attempts. */
const RECONNECT_RETRY_MS = 10_000;

/**
 * The first Sound Manager subscriber opens the socket. GM logout closes it. Events sent while the
 * socket was down are lost, so a listener can ask to hear about every later reconnect and read the
 * server's job list again.
 */
class DownloadEventBus {
  private socket: Socket | null = null;
  private subscribers: Subscriber[] = [];
  private reconnectListeners = new Set<() => void>();
  private hasConnected = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly forward = (event: SocketEvent<DownloadEventType, AnyDownloadPayload>): void => {
    this.publish(event);
  };

  private ensureSocket(): void {
    if (this.socket) return;
    this.socket = getDownloadSocket();
    this.hasConnected = false;
    for (const eventType of DOWNLOAD_EVENTS) this.socket.on(eventType, this.forward);
    this.socket.on("connect", this.handleConnect);
    // Socket.IO gives up after a few attempts, which would leave unfinished entries unmarked until
    // a reload. A slow retry after any loss of the connection keeps trying; connecting an
    // already connecting socket does nothing.
    this.socket.on("disconnect", this.scheduleRetry);
    this.socket.on("connect_error", this.scheduleRetry);
  }

  private readonly handleConnect = (): void => {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const reconnected = this.hasConnected;
    this.hasConnected = true;
    if (reconnected) this.reconnectListeners.forEach((listener) => listener());
  };

  private readonly scheduleRetry = (): void => {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.socket && !this.socket.connected) this.socket.connect();
    }, RECONNECT_RETRY_MS);
  };

  /** Runs `listener` each time the socket connects again after it was lost. Returns the unsubscribe. */
  public onReconnect(listener: () => void): () => void {
    this.ensureSocket();
    this.reconnectListeners.add(listener);
    return () => { this.reconnectListeners.delete(listener); };
  }

  /** Close the socket and drop every subscriber. */
  public stop(): void {
    this.subscribers = [];
    this.reconnectListeners.clear();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (!this.socket) return;
    for (const eventType of DOWNLOAD_EVENTS) this.socket.off(eventType, this.forward);
    this.socket.off("connect", this.handleConnect);
    this.socket.off("disconnect", this.scheduleRetry);
    this.socket.off("connect_error", this.scheduleRetry);
    this.socket = null;
    disconnectSocket(DOWNLOAD_NAMESPACE);
  }

  /**
   * Publish an event to all relevant subscribers
   */
  public publish(
    event: SocketEvent<DownloadEventType, AnyDownloadPayload>
  ): void {
    const eventType = event.type;
    const payload = event.payload;

    this.subscribers.forEach((subscriber) => {
      // Check if subscriber wants this event type
      if (subscriber.eventType && subscriber.eventType !== eventType) {
        return;
      }

      // Check if subscriber wants this download type
      if (
        subscriber.downloadType &&
        subscriber.downloadType !== payload.downloadType
      ) {
        return;
      }

      // Event matches filters, notify subscriber
      subscriber.callback(event);
    });
  }

  /**
   * Subscribe to download events
   */
  public subscribe(
    callback: DownloadListener,
    options?: {
      eventType?: DownloadEventType;
      downloadType?: "audio" | "image" | "document";
    }
  ): () => void {
    const subscriber: Subscriber = {
      callback,
      eventType: options?.eventType,
      downloadType: options?.downloadType,
    };

    this.ensureSocket();
    this.subscribers.push(subscriber);

    // Return unsubscribe function
    return () => {
      this.subscribers = this.subscribers.filter((s) => s !== subscriber);
    };
  }
}

// Singleton instance
export const downloadEventBus = new DownloadEventBus();
