import { io, Socket } from 'socket.io-client';
import { reportSessionRefused } from 'src/api/sessionRefused.js';

// Socket instance cache, with the session token each socket authenticated with.
const socketInstances: Record<string, Socket> = {};
const socketTokens: Record<string, string | null> = {};

/**
 * The AI's namespace. The server looks at the cookies of its handshake, so it gets a connection of its own
 * that can be made anew after an unlock. It is also closed when AI is switched off or locked out, not only
 * when the session has ended, so whoever uses it finds out why and connects again. It never gives up.
 */
const AI_NAMESPACE = '/ai';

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
    reconnectionAttempts: isAi ? Infinity : 5,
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