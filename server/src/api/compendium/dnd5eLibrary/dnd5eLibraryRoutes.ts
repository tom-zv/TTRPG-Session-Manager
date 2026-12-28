import express from "express";
import { trimBodyStrings } from "src/middleware/trimBodyStrings.js";
import { requireGm, userAuth } from "src/middleware/userAuth.js";
import { compendiumJson } from "../compendiumRequest.js";
import controller from "./dnd5eLibraryController.js";

const libraryJson = compendiumJson(express.json({ strict: false }), "Invalid library request body.");

export const sourceRoutes = express.Router();
sourceRoutes.use(userAuth());
sourceRoutes.get("/", controller.listSources);
sourceRoutes.post("/", requireGm, libraryJson, trimBodyStrings, controller.createSource);
sourceRoutes.put("/:code", requireGm, libraryJson, trimBodyStrings, controller.updateSource);
sourceRoutes.delete("/:code", requireGm, controller.deleteSource);

/** Published rules, the same for every signed-in user: they name no campaign record. */
export const ruleRoutes = express.Router();
ruleRoutes.use(userAuth());
ruleRoutes.post("/resolve", libraryJson, controller.resolveRules);

export const vocabularyRoutes = express.Router();
vocabularyRoutes.use(userAuth());
vocabularyRoutes.get("/", controller.listTerms);
vocabularyRoutes.post("/:kind/:code", requireGm, libraryJson, trimBodyStrings, controller.createTerm);
vocabularyRoutes.put("/:kind/:code", requireGm, libraryJson, trimBodyStrings, controller.updateTerm);
vocabularyRoutes.delete("/:kind/:code", requireGm, controller.deleteTerm);
