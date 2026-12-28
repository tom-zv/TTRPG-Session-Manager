import type { NextFunction, Request, Response } from "express";
import { ValidationError } from "src/api/HttpErrors.js";
import type { AuthRequest } from "src/middleware/userAuth.js";
import { parseId } from "src/api/requestParams.js";
import type { PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { validatePcBuildSave, validatePcPartyLevelGrant, validatePcSheetCommand } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { notifyEntityTemplateUpdated } from "src/socket/namespaces/encounters/encounterBroadcasts.js";
import { parseEntityId } from "../requestParams.js";
import { getArtificerOptions } from "./artificerService.js";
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
 * Commands that write the stat block too: a refreshed origin is a build change, and an item's
 * effects start or stop with its attunement or its last charge.
 */
const WRITES_STAT_BLOCK: ReadonlySet<string> = new Set(["refreshOrigin", "attune", "endAttunement", "consumeItem"]);

/**
 * Settling writes the stat block only when it moves maximum HP, which is exactly when it advances the play revision past
 * the one it was checked against: a settle with nothing owed (or only the credit moving under the clamp) notifies no one.
 */
const settledMaximum = (command: PcSheetCommand, sheet: PcSheet) =>
  command.kind === "settleMaxHp" && sheet.revisions.play !== command.expected.play;

/** GET /entities/:id/pc-sheet?campaignId=: the scoped PcSheet. */
async function getPcSheet(req: Request, res: Response, next: NextFunction) {
  try {
    const { user, campaignId, entityId } = sheetRequest(req);
    res.status(200).json(await pcSheetService.getPcSheet(user, campaignId, entityId));
  } catch (error) {
    next(error);
  }
}

async function artificerOptions(req: Request, res: Response, next: NextFunction) {
  try {
    const { user, campaignId, entityId } = sheetRequest(req);
    const { craft } = req.query;
    if (craft !== undefined && (typeof craft !== "string" || craft.length > 255)) throw new ValidationError("Invalid item search.");
    res.status(200).json(await getArtificerOptions(user, campaignId, entityId, craft));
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
    const action = command.value.kind === "paladin" && command.value.action;
    const gear = action && action.kind === "restore" && (action.attunement || action.dust?.kind === "carried");
    if (gear || WRITES_STAT_BLOCK.has(command.value.kind) || settledMaximum(command.value, sheet)
      || ((command.value.kind === "artificer" || command.value.kind === "startingGear" || command.value.kind === "cauldron") && sheet.revisions.inventory !== command.value.expected.inventory)
      || (command.value.kind === "cast" && command.value.potionId !== undefined)
      || (command.value.kind === "rest" && sheet.play.artificer)) notifyEntityTemplateUpdated(entityId);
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

export default { artificerOptions, getPartyLevels, grantPartyLevels, getPcSheet, savePcBuild, runPcSheetCommand };
