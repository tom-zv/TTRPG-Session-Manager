import express from "express";
import { requireGm, userAuth } from "src/middleware/userAuth.js";
import notesController from "./notesController.js";

// Base route - api/notes (GM only)
const router = express.Router();
router.use(userAuth(), requireGm);
router.get("/tree", notesController.getTree);
router.get("/note", notesController.getNote);
router.get("/asset", notesController.getAsset);
export default router;
