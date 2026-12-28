import { Server as HttpServer } from 'http';
import { ExtendedError, Server, Socket } from 'socket.io';
import { endTurnsOutsideLock } from 'src/api/ai/chats/turns.js';
import { authenticateSession } from 'src/api/auth/sessions.js';
import { announceAiLockTo, initAiNamespace } from './namespaces/ai/aiNamespace.js';
import { initEncounterHandlers } from './namespaces/encounters/encounterNamespace.js';

// Socket.IO server instance
let io: Server | null = null;

/**
 * Initialize the Socket.IO server
 */
export const initSocketServer = (httpServer: HttpServer): Server => {
  // Create Socket.IO server
  io = new Server(httpServer, {
    cors: {
      origin: process.env.NODE_ENV === 'production' 
        ? false 
        : 'http://localhost:5173',
      credentials: true
    }
  });
  
  const downloadNamespace = io.of('/download');
  downloadNamespace.use(socketAuth);
  downloadNamespace.use(requireGmSocket);

  const encounterNamespace = io.of('/encounter');
  encounterNamespace.use(socketAuth);
  initEncounterHandlers(encounterNamespace);

  const aiNamespace = io.of('/ai');
  aiNamespace.use(socketAuth);
  aiNamespace.use(requireGmSocket);
  initAiNamespace(aiNamespace);
  
  console.log('Socket.IO server initialized');
  
  return io;
};

/**
 * Get the Socket.IO server instance
 */
export const getSocketIO = (): Server => {
  if (!io) {
    throw new Error('Socket.IO not initialized. Call initSocketServer first.');
  }
  return io;
};

const NAMESPACES = ['/encounter', '/download', '/ai'] as const;

/**
 * For the server's end: closes every live connection once what was told on it is sent. The page takes it for
 * a lost connection and connects again by itself, which it does not after `socket.disconnect()`.
 */
export const closeSockets = async (): Promise<void> => {
  const server = io;
  if (!server) return;
  // The namespaces of a page share one connection.
  const connections = new Set(NAMESPACES.flatMap(name => [...server.of(name).sockets.values()].map(({ conn }) => conn)));
  await Promise.all([...connections].map(connection => new Promise<void>(resolve => {
    connection.once('close', () => { resolve(); });
    connection.close();
  })));
};

/** Drops the live connections of a user whose sessions ended, all but those of `exceptToken`. */
export const disconnectUserSockets = (userId: number, exceptToken?: string): void => {
  // Without a socket server (HTTP tests) nobody is connected.
  if (!io) return;
  for (const name of NAMESPACES) {
    for (const socket of io.of(name).sockets.values()) {
      if (socket.data.user?.id === userId && socket.data.sessionToken !== exceptToken) socket.disconnect();
    }
  }
};

/**
 * Follows up a change of the GM's AI lock: their sockets on `/ai` hear what they may do now and no more
 * than that, and answers nobody may wait for any more are stopped. Await it before the request that
 * changed the lock is answered, so that nothing is told after it. Never fails.
 */
export const announceAiLock = async (userId: number): Promise<void> => {
  await Promise.all([
    io && announceAiLockTo(io.of('/ai'), userId),
    endTurnsOutsideLock(userId).catch((error: unknown) => { console.error('AI answers could not be stopped:', error); }),
  ]);
};

/** Refuses a socket whose user is not a GM; runs after `socketAuth`. */
export const requireGmSocket = (socket: Socket, next: (err?: ExtendedError) => void) => {
  if (!socket.data.user?.is_gm) return next(new Error('Forbidden: GM only'));
  next();
};

export const socketAuth = async (socket: Socket, next: (err?: ExtendedError) => void) => {
  try{
    const token = socket.handshake.auth.token ||
      socket.handshake.query.token;
    
    if (!token) return next(new Error('Auth error: token required'));

    const session = await authenticateSession(token);
    if (!session) return next(new Error('Auth error: invalid token'));
    
    socket.data.user = session.userDb;
    socket.data.sessionToken = session.sessionDb.token;

    next();
  
  } catch (error){
    console.error('Socket auth error:', error);
    next(new Error('Auth error'));
  }
}