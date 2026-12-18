import express from 'express';
import http from 'http';
import cors from 'cors';
import { serverConfig } from './config/server-config.js';
import authRoutes from './api/auth/authRoutes.js';
import userRoutes from './api/users/userRoutes.js';
import campaignRoutes from './api/campaigns/campaignRoutes.js';
import partyLevelRoutes from './api/pcSheets/partyLevelRoutes.js';
import audioRoutes from './api/audio/audioRoutes.js';
import entityRoutes from './api/compendium/entities/entityRoutes.js';
import spellRoutes from './api/compendium/spells/spellRoutes.js';
import itemRoutes from './api/compendium/items/itemRoutes.js';
import pcCatalogRoutes from './api/compendium/pcCatalog/pcCatalogRoutes.js';
import effectRoutes from './api/compendium/effects/effectRoutes.js';
import { sourceRoutes, vocabularyRoutes } from './api/compendium/dnd5eLibrary/dnd5eLibraryRoutes.js';
import { HttpError } from './api/HttpErrors.js';
import { INVENTORY_LIMITS } from 'shared/domain/encounters/dnd5e/inventory.js';
import encounterRoutes from './api/encounters/encounterRoutes.js';
import encounterLibraryRoutes from './api/encounters/library/libraryRoutes.js';
import notesRoutes from './api/notes/notesRoutes.js';
import path from 'path';
import { initSocketServer } from './socket/index.js';
import { errorHandler } from './middleware/errorHandler.js';

export function createApp() {
  const app = express();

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
  // A full inventory replacement: every row at its name, notes and row ID limits, each code unit
  // escaped as six bytes (\uXXXX), plus room for the keys (escaped too), numbers and link of each row.
  const inventoryBodyLimit =
    INVENTORY_LIMITS.items * ((INVENTORY_LIMITS.name + INVENTORY_LIMITS.notes + INVENTORY_LIMITS.rowId) * 6 + 256) + 1024;
  app.put('/api/dnd5e/entities/:id/inventory', boundedJson(inventoryBodyLimit, 'Inventory request body is too large.'));
  // A whole character build carries the acquired rules text and spell details of every feature.
  app.put('/api/dnd5e/entities/:id/pc-sheet/build', boundedJson('4mb', 'Character build request body exceeds 4 MiB.'));
  // Notes parse their own bodies after the GM check, so they come before the app-wide parsers.
  app.use('/api/notes', notesRoutes);
  app.use('/api/dnd5e/pc-options', pcCatalogRoutes);
  app.use('/api/dnd5e/effects', effectRoutes);
  app.use('/api/dnd5e/sources', sourceRoutes);
  app.use('/api/dnd5e/vocabulary', vocabularyRoutes);
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  // Static File Serving
  // -----------------
  // Serve static audiofiles from the public directory (TTRPG_PUBLIC_DIR when set)
  app.use('/audio', express.static(serverConfig.audioDir));
  app.use('/images', express.static(path.join(serverConfig.publicDir, 'images')));

  // API Routes
  // ---------
  app.use('/api/auth', authRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/campaigns', campaignRoutes);
  app.use('/api/audio', audioRoutes);
  app.use('/api/dnd5e/party-levels', partyLevelRoutes);
  app.use('/api/dnd5e/spells', spellRoutes);
  app.use('/api/dnd5e/items', itemRoutes);
  app.use('/api/:system/entities', entityRoutes);
  app.use('/api/dnd5e/encounters/library', encounterLibraryRoutes);
  app.use('/api/:system/encounters', encounterRoutes);

  // Production Configuration
  // ----------------------
  // Serve static files
  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.join(serverConfig.rootDir, '../client/dist')));

    // Handle any requests that don't match the API routes
    app.get('/{*path}', (_req, res) => {
      res.sendFile(path.join(serverConfig.rootDir, '../client/dist/index.html'));
    });
  }

  app.use(errorHandler);


  return app;
}

export function createServer() {
  const app = createApp();
  const httpServer = http.createServer(app);
  const io = initSocketServer(httpServer);
  return { app, httpServer, io };
}
