import express from "express";
import { requireGm, userAuth } from "src/middleware/userAuth.js";
import agentChangeController from "./changes/agentChangeController.js";
import aiChatController from "./chats/aiChatController.js";
import libraryController from "./library/libraryController.js";
import aiLockController from "./lock/aiLockController.js";
import pictureController, { pictureBody } from "./pictures/pictureController.js";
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
router.post("/providers/:id/refresh", aiChatController.refreshProvider);
router.put("/choice", aiChatController.chooseForNewChats);
router.put("/favorites", aiChatController.setFavorites);
router.get("/library", libraryController.getLibrary);
router.post("/library/context", libraryController.getContext);
router.post("/library/expand", libraryController.expandPrompt);
router.post("/library/starters", libraryController.addStarters);
router.get("/chats", aiChatController.getChats);
router.post("/chats", aiChatController.createChat);
router.get("/chats/:id", aiChatController.getChat);
router.patch("/chats/:id", aiChatController.renameChat);
router.delete("/chats/:id", aiChatController.deleteChat);
router.post("/chats/:id/prompts", aiChatController.sendPrompt);
router.post("/chats/:id/choice", aiChatController.chooseModel);
router.post("/chats/:id/stop", aiChatController.stopAnswer);
router.post("/chats/:id/approvals/:approvalId", aiChatController.answerApproval);
router.post("/chats/:id/pictures", pictureBody, pictureController.addPicture);
router.get("/chats/:id/pictures/:pictureId", pictureController.getPicture);
router.get("/chats/:id/changes/:changeId", agentChangeController.getTexts);
router.post("/chats/:id/changes/undo", agentChangeController.undoChanges);
router.post("/chats/:id/changes/keep", agentChangeController.keepChanges);

export default router;
