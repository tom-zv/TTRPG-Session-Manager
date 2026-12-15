import type { NextFunction, Request, Response } from "express";
import { ValidationError } from "src/api/HttpErrors.js";
import type { AuthRequest } from "src/middleware/userAuth.js";
import { parseId } from "src/api/requestParams.js";
import { validatePcBuildSave, validatePcPartyLevelGrant, validatePcSheetCommand } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { notifyEntityTemplateUpdated } from "src/socket/namespaces/encounters/encounterBroadcasts.js";
import { parseEntityId } from "../requestParams.js";
import pcSheetService from "./pcSheetService.js";

// Character sheets are D&D 5e only. Every route needs ?campaignId=; see pcSheetAccess for access.
function sheetRequest(req: Request) {
  const { id, system } = req.params as { id: string; system?: string };
  const entityId = parseEntityId(id);
  if (system !== "dnd5e") throw new ValidationError("Unsupported system.");
  const campaignId = parseId(req.query.campaignId, "campaign ID");
  return { user: (req as AuthRequest).userSession!.userDb, campaignId, entityId };
}

/**
 * Commands that write the stat block too: a refreshed origin is a build change, an item's
 * effects start or stop with its attunement or its last charge, and settling moves maximum HP.
 */
const WRITES_STAT_BLOCK: ReadonlySet<string> = new Set(["refreshOrigin", "attune", "endAttunement", "consumeItem", "settleMaxHp"]);

/** GET /entities/:id/pc-sheet?campaignId=: the scoped PcSheet. */
async function getPcSheet(req: Request, res: Response, next: NextFunction) {
  try {
    const { user, campaignId, entityId } = sheetRequest(req);
    res.status(200).json(await pcSheetService.getPcSheet(user, campaignId, entityId));
  } catch (error) {
    next(error);
  }
}

/** PUT /entities/:id/pc-sheet/build?campaignId=: body PcBuildSave; answers the saved PcSheet. */
async function savePcBuild(req: Request, res: Response, next: NextFunction) {
  try {
    const { user, campaignId, entityId } = sheetRequest(req);
    const save = validatePcBuildSave(req.body);
    if (!save.ok) throw new ValidationError("Invalid character build.", save.issues);
    const sheet = await pcSheetService.savePcBuild(user, campaignId, entityId, save.value);
    notifyEntityTemplateUpdated(entityId);
    res.status(200).json(sheet);
  } catch (error) {
    next(error);
  }
}

/** POST /entities/:id/pc-sheet/commands?campaignId=: body PcSheetCommand; answers the resulting PcSheet. */
async function runPcSheetCommand(req: Request, res: Response, next: NextFunction) {
  try {
    const { user, campaignId, entityId } = sheetRequest(req);
    const command = validatePcSheetCommand(req.body);
    if (!command.ok) throw new ValidationError("Invalid command.", command.issues);
    const sheet = await pcSheetService.runPcSheetCommand(user, campaignId, entityId, command.value);
    if (WRITES_STAT_BLOCK.has(command.value.kind)) notifyEntityTemplateUpdated(entityId);
    res.status(200).json(sheet);
  } catch (error) {
    next(error);
  }
}

/** GET /api/dnd5e/party-levels?campaignId=: the party's levels (GM). */
async function getPartyLevels(req: Request, res: Response, next: NextFunction) {
  try {
    const campaignId = parseId(req.query.campaignId, "campaign ID");
    res.status(200).json(await pcSheetService.getPartyLevels((req as AuthRequest).userSession!.userDb, campaignId));
  } catch (error) {
    next(error);
  }
}

/** POST /api/dnd5e/party-levels?campaignId=: body PcPartyLevelGrant; answers the party's levels (GM). */
async function grantPartyLevels(req: Request, res: Response, next: NextFunction) {
  try {
    const campaignId = parseId(req.query.campaignId, "campaign ID");
    const grant = validatePcPartyLevelGrant(req.body);
    if (!grant.ok) throw new ValidationError("Invalid party level grant.", grant.issues);
    res.status(200).json(await pcSheetService.grantPartyLevels((req as AuthRequest).userSession!.userDb, campaignId, grant.value));
  } catch (error) {
    next(error);
  }
}

export default { getPartyLevels, grantPartyLevels, getPcSheet, savePcBuild, runPcSheetCommand };
