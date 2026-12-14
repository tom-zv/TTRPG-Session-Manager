import express from "express";
import downloadController from "./downloadController.js";

// Base route - api/audio/downloads
const router = express.Router();

// GET / - Queued and running URL download jobs
router.get("/", downloadController.getDownloadJobs);

export default router;
