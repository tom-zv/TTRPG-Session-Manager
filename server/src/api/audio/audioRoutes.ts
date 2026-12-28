import express from 'express';
import { userAuth, requireGm } from 'src/middleware/userAuth.js';
import fileRoutes from './files/fileRoutes.js';
import folderRoutes from './folders/folderRoutes.js';
import collectionRoutes from './collections/collectionRoutes.js';
import macroRoutes from './macros/macroRoutes.js';
import packRoutes from './packs/packRoutes.js';
import downloadRoutes from './downloads/downloadRoutes.js';

// Base route - api/audio
// This file is responsible for mounting all the audio-related routes

const router = express.Router();

// Audio is a GM surface: every route below needs a signed-in GM.
// The files themselves are under /audio, for GMs only through a cookie (media elements cannot send a token).
router.use(userAuth(), requireGm);

// Mount file routes at /files
router.use('/files', fileRoutes);

// Mount folder routes at /folders
router.use('/folders', folderRoutes);

// Mount collection routes at /collections
router.use('/collections', collectionRoutes);

router.use('/packs', packRoutes);

// Mount macro routes at /macros
router.use('/macro', macroRoutes);

// Mount download job routes at /downloads
router.use('/downloads', downloadRoutes);

export default router;
