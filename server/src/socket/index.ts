import { Server as HttpServer } from 'http';
import { ExtendedError, Server, Socket } from 'socket.io';
import { getSessionByToken, getUserByToken } from 'src/api/auth/authModel.js';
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

/** Drops the live connections of a user whose sessions ended, all but those of `exceptToken`. */
export const disconnectUserSockets = (userId: number, exceptToken?: string): void => {
  // Without a socket server (HTTP tests) nobody is connected.
  if (!io) return;
  for (const name of ['/encounter', '/download']) {
    for (const socket of io.of(name).sockets.values()) {
      if (socket.data.user?.id === userId && socket.data.sessionToken !== exceptToken) socket.disconnect();
    }
  }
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

    const session = await getSessionByToken(token);
    if (!session || new Date(session.expires_at) < new Date()) {
      return next(new Error('Auth error: invalid token'));
    }

    const user = await getUserByToken(token);

    if (!user) return next(new Error('Auth error: invalid token'));
    
    socket.data.user = user;
    socket.data.sessionToken = session.token;

    next();
  
  } catch (error){
    console.error('Socket auth error:', error);
    next(new Error('Auth error'));
  }
}