import express from "express";
import { trimBodyStrings } from "src/middleware/trimBodyStrings.js";
import packController from "./packController.js";

const router = express.Router();

router.get("/", packController.listPacks);
router.get("/:id", packController.getPack);
router.post("/", trimBodyStrings, packController.createPack);
router.delete("/:id", packController.deletePack);

export default router;
