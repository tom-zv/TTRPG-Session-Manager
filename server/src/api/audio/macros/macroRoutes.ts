import express from 'express';
import { trimBodyStrings } from 'src/middleware/trimBodyStrings.js';
import macroController from './macroController.js';

// Base route - api/audio/macro
const router = express.Router();

// GET /macro - Get all macros
router.get('/', macroController.getAllMacros);

// GET /macro/:id - Get a macro by ID
router.get('/:id', macroController.getMacroById);

// POST /macro - Create a new macro
router.post('/', trimBodyStrings, macroController.createMacro);

// PUT /macro/:id - Update a macro
router.put('/:id', trimBodyStrings, macroController.updateMacro);

// DELETE /macro/:id - Delete a macro
router.delete('/:id', macroController.deleteMacro);

// POST /macro/:id/files - Add a file to a macro
router.post('/:id/files', macroController.addFileToMacro);

// POST /macro/:id/files/batch - Add multiple files to a macro
router.post('/:id/files/batch', macroController.addFilesToMacro);

// DELETE /macro/:id/files/:fileId - Remove a file from a macro
router.delete('/:id/files/:fileId', macroController.removeFileFromMacro);

// PUT /macro/:id/files/:fileId - Update a file in a macro (delay, volume)
router.put('/:id/files/:fileId', macroController.updateMacroFile);

export default router;