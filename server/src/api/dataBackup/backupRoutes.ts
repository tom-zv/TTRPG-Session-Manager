import express from 'express';
import { requireGm, userAuth } from 'src/middleware/userAuth.js';
import backupController from './backupController.js';

const router = express.Router();
router.get('/status', userAuth(), requireGm, backupController.status);

export default router;
