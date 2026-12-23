import { io, Socket } from 'socket.io-client';
import { reportSessionRefused } from 'src/api/sessionRefused.js';

// Socket instance cache, with the session token each socket authenticated with.
const socketInstances: Record<string, Socket> = {};
const socketTokens: Record<string, string | null> = {};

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
  
  // Create new socket instance
  const socket = io(`${baseUrl}${namespace}`, {
    reconnectionAttempts: 5,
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

  // The server itself closes a socket only when its session has ended.
  socket.on('disconnect', (reason) => {
    if (reason === 'io server disconnect') reportSessionRefused();
  });

  socket.on('connect_error', (error) => {
    console.error(`Socket connection error for namespace ${namespace}:`, error);
    if (error.message === 'Auth error: invalid token') reportSessionRefused();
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