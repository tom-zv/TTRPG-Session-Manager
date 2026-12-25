import express from "express";
import { requireGm, userAuth } from "src/middleware/userAuth.js";
import agentChangeController from "./changes/agentChangeController.js";
import aiChatController from "./chats/aiChatController.js";
import aiLockController from "./lock/aiLockController.js";
import { requireAi } from "./requireAi.js";

// Base route - api/ai (GM only)
const router = express.Router();
router.use(userAuth(), requireGm);

// The lock itself, the only part a GM reaches without unlocking.
router.get("/lock", aiLockController.getLock);
// Not trimmed: the password counts exactly as typed. A wrong try is a 400, too many are a 429.
router.post("/unlock", aiLockController.unlock);
router.post("/lock", aiLockController.lockNow);

// Everything below needs the lock open. Add new routes here.
router.use(requireAi);
router.get("/devices", aiLockController.getDevices);
router.delete("/devices/:id", aiLockController.deleteDevice);

router.get("/providers", aiChatController.getProviders);
router.get("/chats", aiChatController.getChats);
router.post("/chats", aiChatController.createChat);
router.get("/chats/:id", aiChatController.getChat);
router.post("/chats/:id/prompts", aiChatController.sendPrompt);
router.post("/chats/:id/stop", aiChatController.stopAnswer);
router.post("/chats/:id/approvals/:approvalId", aiChatController.answerApproval);
router.get("/chats/:id/changes/:changeId", agentChangeController.getTexts);
router.post("/chats/:id/changes/undo", agentChangeController.undoChanges);
router.post("/chats/:id/changes/keep", agentChangeController.keepChanges);

export default router;
