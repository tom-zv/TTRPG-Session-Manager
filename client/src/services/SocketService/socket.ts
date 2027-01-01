import { io, Socket } from 'socket.io-client';
import { reportSessionRefused } from 'src/api/sessionRefused.js';

// Socket instance cache, with the session token each socket authenticated with.
const socketInstances: Record<string, Socket> = {};
const socketTokens: Record<string, string | null> = {};

/**
 * The AI's namespace. The server looks at the cookies of its handshake, so it gets a connection of its own
 * that can be made anew after an unlock. It is also closed when AI is switched off or locked out, not only
 * when the session has ended, so whoever uses it finds out why and connects again.
 */
const AI_NAMESPACE = '/ai';

/** Socket.IO does not try again after the server refused a handshake. */
const REFUSED_AGAIN_MS = 3000;

/** Sockets whose token the server refused. Only another session gets a working one. */
const refusedSockets = new WeakSet<Socket>();

/**
 * Connects a socket that nothing is retrying. One that is already trying may be in its handshake, where
 * `connect()` would open a second connection.
 */
export const reopenSocket = (socket: Socket): void => {
  if (!socket.connected && !socket.active && !refusedSockets.has(socket)) socket.connect();
};

/** A phone that comes back does not wait for the next try of a socket nobody is retrying. */
const reopenClosed = () => {
  for (const [namespace, socket] of Object.entries(socketInstances)) {
    // The AI's sockets are retried by whoever uses them.
    if (namespace !== AI_NAMESPACE) reopenSocket(socket);
  }
};
window.addEventListener('online', reopenClosed);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') reopenClosed();
});

/**
 * Get or create a socket instance for a specific namespace. A socket is bound to the account it
 * authenticated as at its handshake, so a cached socket of another session is replaced.
 */
export const getSocket = (namespace: string = '/'): Socket => {
  const currentToken = localStorage.getItem('sessionToken');
  const cached = socketInstances[namespace];
  if (cached && socketTokens[namespace] === currentToken) {
    return cached;
  }
  if (cached) {
    cached.disconnect();
    delete socketInstances[namespace];
  }

  // Connect to the current origin (Express in production; Vite proxies /socket.io in dev)
  const baseUrl = window.location.origin;
  
  // Get auth token for socket authentication
  const token = currentToken;
  
  const isAi = namespace === AI_NAMESPACE;
  // Create new socket instance
  const socket = io(`${baseUrl}${namespace}`, {
    reconnectionAttempts: Infinity,
    // With jitter, Socket.IO's backoff overflows after about a thousand tries and half the waits become 0.
    randomizationFactor: 0,
    forceNew: isAi,
    reconnectionDelay: 1000,
    autoConnect: true,
    auth: {
      token: token
    }
  });

  // Setup socket event listeners for connection management
  // socket.on('connect', () => {
  //   console.log(`Socket connected to namespace: ${namespace}`);
  // });

  // The server itself closes any other socket only when its session has ended.
  socket.on('disconnect', (reason) => {
    if (reason === 'io server disconnect' && !isAi) reportSessionRefused();
  });

  socket.on('connect_error', (error) => {
    console.error(`Socket connection error for namespace ${namespace}:`, error);
    if (error.message === 'Auth error: invalid token') {
      refusedSockets.add(socket);
      reportSessionRefused();
    }
    // A refusal for any other reason can pass, for example while the database is still starting.
    else if (!isAi && !socket.active) {
      setTimeout(() => {
        if (socketInstances[namespace] === socket) reopenSocket(socket);
      }, REFUSED_AGAIN_MS);
    }
  });

  // Store instance in cache
  socketInstances[namespace] = socket;
  socketTokens[namespace] = token;
  return socket;
};

/**
 * Disconnect a specific socket namespace or all sockets
 */
export const disconnectSocket = (namespace?: string): void => {
  if (namespace && socketInstances[namespace]) {
    socketInstances[namespace].disconnect();
    delete socketInstances[namespace];
  } else if (!namespace) {
    // Disconnect all sockets
    Object.values(socketInstances).forEach(socket => socket.disconnect());
    Object.keys(socketInstances).forEach(key => delete socketInstances[key]);
  }
};