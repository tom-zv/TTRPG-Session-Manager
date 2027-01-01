import { collectionCover } from './api/audio/collections/collectionController.js';
import galleryRoutes from "./api/gallery/galleryRoutes.js";
import express from 'express';
import http from 'http';
import cors from 'cors';
import { serverConfig } from './config/server-config.js';
import aiRoutes from './api/ai/aiRoutes.js';
import authRoutes from './api/auth/authRoutes.js';
import backupRoutes from './api/dataBackup/backupRoutes.js';
import userRoutes from './api/users/userRoutes.js';
import campaignRoutes from './api/campaigns/campaignRoutes.js';
import partyLevelRoutes from './api/pcSheets/partyLevelRoutes.js';
import audioRoutes from './api/audio/audioRoutes.js';
import entityRoutes from './api/compendium/entities/entityRoutes.js';
import spellRoutes from './api/compendium/spells/spellRoutes.js';
import itemRoutes from './api/compendium/items/itemRoutes.js';
import pcCatalogRoutes from './api/compendium/pcCatalog/pcCatalogRoutes.js';
import effectRoutes from './api/compendium/effects/effectRoutes.js';
import { ruleRoutes, sourceRoutes, vocabularyRoutes } from './api/compendium/dnd5eLibrary/dnd5eLibraryRoutes.js';
import { HttpError, NotFoundError } from './api/HttpErrors.js';
import { INVENTORY_LIMITS } from 'shared/domain/encounters/dnd5e/inventory.js';
import encounterRoutes from './api/encounters/encounterRoutes.js';
import encounterLibraryRoutes from './api/encounters/library/libraryRoutes.js';
import notesRoutes from './api/notes/notesRoutes.js';
import path from 'path';
import { initSocketServer } from './socket/index.js';
import { acceptRequest } from './middleware/acceptedRequests.js';
import { errorHandler } from './middleware/errorHandler.js';
import { mediaAuth } from './middleware/mediaAuth.js';
import { compressJson } from './middleware/compressJson.js';

export function createApp() {
  const app = express();
  // The address a request comes from: X-Forwarded-For counts only from a proxy on this machine (Vite, Tailscale).
  app.set('trust proxy', 'loopback');

  // Middleware Configuration
  // -----------------------

  const allowedOrigins = new Set([
    'http://localhost:5173',
    'http://localhost:3000',
    ...serverConfig.clientOrigin.split(',').map((o) => o.trim()).filter(Boolean),
  ]);

  const isAllowedNetworkOrigin = (origin: string): boolean => {
    try {
      const { protocol, hostname, port } = new URL(origin);
      if (protocol !== 'http:' && protocol !== 'https:') return false;

      // Tailscale MagicDNS / tailscale serve (*.ts.net)
      if (hostname.endsWith('.ts.net')) return true;

      // Private LAN (RFC 1918) and Tailscale CGNAT (100.64.0.0/10)
      const isPrivateLanOrTailscale =
        /^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname) ||
        /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname) ||
        /^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(hostname) ||
        /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(hostname);

      if (!isPrivateLanOrTailscale) return false;
      return port === '' || port === String(serverConfig.port) || port === '5173';
    } catch {
      return false;
    }
  };

  app.use(cors((req, cb) => {
    const origin = req.get('origin');
    // allow server-to-server / curl - no Origin header
    if (!origin) return cb(null, { origin: true, credentials: true });

    const reqHost = req.get('x-forwarded-host') || req.get('host');
    const reqProto = (req.get('x-forwarded-proto') || req.protocol).split(',')[0].trim();
    const isSameOrigin = Boolean(reqHost && origin === `${reqProto}://${reqHost}`);

    if (isSameOrigin || allowedOrigins.has(origin) || isAllowedNetworkOrigin(origin)) {
      return cb(null, { origin: true, credentials: true });
    }

    return cb(new Error(`CORS blocked origin: ${origin}`));
  }));

  app.use(acceptRequest);
  app.use(compressJson);

  // Routes whose valid bodies exceed Express's 100 KiB default get their own bounded parser. A body
  // over the bound is a deliberate 413; every other route keeps the default.
  const boundedJson = (limit: number | string, tooLarge: string): express.RequestHandler => {
    const parse = express.json({ limit });
    return (req, res, next) => {
      parse(req, res, (error?: unknown) => {
        if (error && typeof error === 'object' && 'type' in error && error.type === 'entity.too.large') {
          return next(new HttpError(413, tooLarge));
        }
        next(error);
      });
    };
  };

  // A full item snapshot can contain a 65,535-character description plus bounded lists.
  // 1 MiB covers those fields even when JSON escapes each UTF-16 code unit as six bytes.
  app.use('/api/dnd5e/items', boundedJson('1mb', 'Item request body exceeds 1 MiB.'));
  // A message to an AI agent, each code unit escaped as six bytes.
  app.use('/api/ai/chats', boundedJson('512kb', 'The message is too long.'));
  // A full inventory replacement: every row at its name, notes and row ID limits, each code unit
  // escaped as six bytes (\uXXXX), plus room for the keys (escaped too), numbers and link of each row.
  const inventoryBodyLimit =
    INVENTORY_LIMITS.items * ((INVENTORY_LIMITS.name + INVENTORY_LIMITS.notes + INVENTORY_LIMITS.rowId) * 6 + 256) + 1024;
  app.put('/api/dnd5e/entities/:id/inventory', boundedJson(inventoryBodyLimit, 'Inventory request body is too large.'));
  // A whole character build carries the acquired rules text and spell details of every feature.
  app.put('/api/dnd5e/entities/:id/pc-sheet/build', boundedJson('4mb', 'Character build request body exceeds 4 MiB.'));
  // Notes parse their own bodies after the GM check, so they come before the app-wide parsers.
  app.use('/api/notes', notesRoutes);
  app.use('/api/campaigns/:campaignId/gallery', galleryRoutes);
  app.use('/api/dnd5e/pc-options', pcCatalogRoutes);
  app.use('/api/dnd5e/effects', effectRoutes);
  app.use('/api/dnd5e/sources', sourceRoutes);
  app.use('/api/dnd5e/vocabulary', vocabularyRoutes);
  app.use('/api/dnd5e/rules', ruleRoutes);
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  // Static File Serving
  // -----------------
  // Covers and sounds share the GM media cookie. Never expose the Gallery directory.
  app.use('/audio', mediaAuth);
  app.get('/audio/covers/:digest.webp', collectionCover);
  app.use('/audio', express.static(serverConfig.audioDir, {
    cacheControl: false,
    setHeaders: res => { res.setHeader('Cache-Control', 'private, max-age=0'); },
  }));

  // API Routes
  // ---------
  app.use('/api/ai', aiRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/backups', backupRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/campaigns', campaignRoutes);
  app.use('/api/audio', audioRoutes);
  app.use('/api/dnd5e/party-levels', partyLevelRoutes);
  app.use('/api/dnd5e/spells', spellRoutes);
  app.use('/api/dnd5e/items', itemRoutes);
  app.use('/api/:system/entities', entityRoutes);
  app.use('/api/dnd5e/encounters/library', encounterLibraryRoutes);
  app.use('/api/:system/encounters', encounterRoutes);

  // Stop unanswered API and media requests from falling through to the production SPA fallback.
  app.use(['/api', '/audio', '/images'], (_req, _res, next) => {
    next(new NotFoundError('Not found'));
  });

  // Production Configuration
  // ----------------------
  // Serve static files
  if (process.env.NODE_ENV === 'production') {
    app.use(clientFiles(path.join(serverConfig.rootDir, '../client/dist')));
  }

  app.use(errorHandler);


  return app;
}

export function clientFiles(root: string) {
  const router = express.Router();

  const sendClientFile: express.RequestHandler = (req, res, next) => {
    const file = req.path.startsWith('/assets/') ? req.path.slice(1) : 'index.html';
    const compressed = /\.(js|css|html)$/.test(file);
    const immutable = /-[\w-]{8}\.\w+$/.test(file);
    if (compressed) res.vary('Accept-Encoding');

    function send(encodings: string[]) {
      // Browsers usually list gzip first with no weights. Prefer the smaller Brotli
      // file in that case and leave explicit preferences to Express.
      const encoding = !req.get('Accept-Encoding')?.includes(';') && encodings.includes('br')
        ? req.acceptsEncodings('br') || req.acceptsEncodings(encodings)
        : req.acceptsEncodings(encodings);
      if (!encoding) {
        res.sendStatus(406);
        return;
      }
      const suffix = encoding === 'br' ? '.br' : encoding === 'gzip' ? '.gz' : '';
      res.type(path.extname(file) || 'application/octet-stream');
      res.sendFile(file + suffix, {
        root,
        headers: {
          'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
          ...(suffix && { 'Content-Encoding': encoding }),
        },
      }, error => {
        if (!error || ('code' in error && error.code === 'ECONNABORTED') ||
          ('syscall' in error && error.syscall === 'write')) return;
        if (res.headersSent || !('status' in error) || error.status !== 404) return next(error);
        // A deployment without sidecars can still serve the original file.
        if (suffix) return send(encodings.filter(candidate => candidate !== encoding));
        res.sendStatus(404);
      });
    }

    send(compressed ? ['br', 'gzip', 'identity'] : ['identity']);
  };

  router.get(['/', '/index.html', /^\/assets\/[\w.-]+$/], sendClientFile);
  // Never return the SPA document for a chunk from a previous build.
  router.use('/assets', (_req, res) => { res.sendStatus(404); });
  router.use(express.static(root, { index: false }));
  router.get('/{*path}', sendClientFile);
  return router;
}

export function createServer() {
  const app = createApp();
  const httpServer = http.createServer(app);
  const io = initSocketServer(httpServer);
  return { app, httpServer, io };
}
