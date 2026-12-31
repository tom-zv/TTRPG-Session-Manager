import { Request, Response, NextFunction } from "express";
import { AuthRequest } from "src/middleware/userAuth.js";
import { notifyEncounterDeleted } from "src/socket/namespaces/encounters/encounterBroadcasts.js";
import encounterService from "./encounterService.js";
import damagePreviewService from "./dnd5e/damagePreviewService.js";
import boardSheetsService from "./dnd5e/boardSheetsService.js";
import { ValidationError } from "../HttpErrors.js";
import { parseId } from "src/api/requestParams.js";
import { MAX_DAMAGE_RECIPIENTS } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import { isSupportedSystem, STATUS_BY_PHASE } from "shared/domain/encounters/coreEncounter.js";
import type { DnD5eEncounterDetails } from "shared/domain/encounters/dnd5e/encounter.js";
import { isPlainObject } from "shared/domain/encounters/settings.js";
import {
  dnd5eEncounterDbToDomainSummary,
  dnd5eEncounterToInsertDb,
  dnd5eEncounterToUpdateDb,
} from "src/api/encounters/dnd5e/dnd5eEncounterTransformer.js";

function parseEncounterName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) {
    throw new ValidationError("Encounter name must be a nonempty string.");
  }
  // VARCHAR(128) counts Unicode code points. Reject unpaired surrogates before UTF-8 conversion.
  if (/[\uD800-\uDFFF]/u.test(name)) {
    throw new ValidationError("Encounter name must be valid Unicode.");
  }
  if (Array.from(name).length > 128) {
    throw new ValidationError("Encounter name must be at most 128 characters.");
  }
  return name;
}

function parseText(value: unknown, label: string, fits: (text: string) => boolean): string {
  if (typeof value !== "string") throw new ValidationError(`Encounter ${label} must be text.`);
  if (!fits(value)) throw new ValidationError(`Encounter ${label} is too long.`);
  return value;
}

const atMost = (characters: number) => (text: string) => Array.from(text).length <= characters;

/** The metadata an edit may change. Other fields are ignored, but an edit of nothing else is refused. */
function parseEncounterUpdate(data: unknown): Partial<DnD5eEncounterDetails> {
  if (!isPlainObject(data)) throw new ValidationError("Update data is required");
  const { name, description, location, difficulty, status, gmNotes } = data;
  const update: Partial<DnD5eEncounterDetails> = {};

  if (name !== undefined) update.name = parseEncounterName(name);
  // The limits are the columns': TEXT counts bytes, VARCHAR characters.
  if (description !== undefined) {
    update.description = parseText(description, "description", text => Buffer.byteLength(text) <= 65_535);
  }
  if (location !== undefined) update.location = parseText(location, "location", atMost(128));
  if (difficulty !== undefined) update.difficulty = parseText(difficulty, "difficulty", atMost(64));
  if (status !== undefined) {
    const known = Object.values(STATUS_BY_PHASE).find(value => value === status);
    if (!known) throw new ValidationError("Status must be one of: planned, active, completed");
    update.status = known;
  }
  if (gmNotes !== undefined) {
    if (!isPlainObject(gmNotes) || typeof gmNotes.text !== "string" || typeof gmNotes.timestamp !== "string") {
      throw new ValidationError("GM notes must have a text and a timestamp.");
    }
    update.gmNotes = { text: gmNotes.text, timestamp: gmNotes.timestamp };
  }

  if (Object.keys(update).length === 0) throw new ValidationError("Update data is required");
  return update;
}

async function insertEncounter(
  req: Request,
  res: Response,
  next: NextFunction
) {
  // Expected body: { campaignId: number, data: CreatePayload<DnD5eEncounterDetails> }
  // Which is: Omit<DnD5eEncounterDetails, 'id' | 'createdAt' | 'campaignId'>
  const { data, campaignId: rawCampaignId } = req.body ?? {};
  const { system } = req.params as { system?: string };

  try {
    if (!isSupportedSystem(system)) {
      throw new ValidationError("Unsupported system.");
    }
    // The campaign is always explicit: the client sends the one it has selected.
    const campaignId = parseId(rawCampaignId, "campaign ID");
    const name = parseEncounterName(data?.name);

    // Get the system_id from the database
    const systemId = await encounterService.getSystemId(system);

    let formattedData;
    switch (system) {
      case "dnd5e":
        formattedData = dnd5eEncounterToInsertDb({ ...data, name }, systemId, campaignId);
        break;
      default:
        throw new ValidationError("Unsupported system.");
    }

    const insertId = await encounterService.insertEncounter(system, formattedData, (req as AuthRequest).userSession!.userDb);
    res.status(201).json({ insertId });
    
  } catch (error) {
    next(error);
  }
}

async function getEncounterDetails(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const { id, system } = req.params as { id: string; system?: string };

  try {
    if (!isSupportedSystem(system)) {
      throw new ValidationError("Unsupported system.");
    }
    const encounterId = parseId(id, "encounter ID");
    const campaignId = parseId(req.query.campaignId, "campaign ID");

    const encounterDetails = await encounterService.getCampaignEncounterDetails(
      (req as AuthRequest).userSession!.userDb,
      campaignId,
      encounterId,
    );

    res.status(200).json({ encounterDetails });
    
  } catch (error) {
    next(error);
  }
}

async function getLifecycleReview(req: Request, res: Response, next: NextFunction) {
  try {
    const { action } = req.query;
    if (req.params.system !== "dnd5e" ||
        (action !== "endCombat" && action !== "resetEncounter" && action !== "deleteEncounter")) {
      throw new ValidationError("Unsupported encounter action.");
    }
    res.json(await encounterService.getLifecycleReview(
      (req as AuthRequest).userSession!.userDb, parseId(req.query.campaignId, "campaign ID"),
      parseId(req.params.id, "encounter ID"), action,
    ));
  } catch (error) {
    next(error);
  }
}

async function getDuplicateReview(req: Request, res: Response, next: NextFunction) {
  try {
    const { user, campaignId, encounterId } = boardRequest(req);
    res.status(200).json(await encounterService.getDuplicateReview(user, campaignId, encounterId));
  } catch (error) {
    next(error);
  }
}

async function duplicateEncounter(req: Request, res: Response, next: NextFunction) {
  // Expected body: DuplicateEncounterRequest. Everything copied is read again here, never taken from the client.
  try {
    if (req.params.system !== "dnd5e") throw new ValidationError("Unsupported system.");
    const { campaignId, name, review, includeReminders } = req.body ?? {};
    if (typeof review !== "string" || !/^[a-f0-9]{64}$/.test(review)) {
      throw new ValidationError("Review the fight before duplicating it.");
    }
    if (typeof includeReminders !== "boolean") throw new ValidationError("Choose whether to bring the planned reminders.");
    const insertId = await encounterService.duplicateEncounter(
      (req as AuthRequest).userSession!.userDb, parseId(req.params.id, "encounter ID"),
      { campaignId: parseId(campaignId, "campaign ID"), name: parseEncounterName(name), review, includeReminders },
    );
    res.status(201).json({ insertId });
  } catch (error) {
    next(error);
  }
}

async function getOpeningHp(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    if (req.params.system !== "dnd5e") {
      throw new ValidationError("Unsupported system.");
    }
    const encounterId = parseId(req.params.id, "encounter ID");
    const campaignId = parseId(req.query.campaignId, "campaign ID");
    res.status(200).json(await encounterService.getOpeningHp(
      (req as AuthRequest).userSession!.userDb, campaignId, encounterId,
    ));
  } catch (error) {
    next(error);
  }
}

/** Instance IDs start at 0, unlike database IDs. */
function parseInstanceId(value: string, label: string): number {
  const id = /^\d{1,15}$/.test(value) ? Number(value) : NaN;
  if (Number.isNaN(id)) throw new ValidationError(`Invalid ${label}`);
  return id;
}

async function getDamagePreview(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    if (req.params.system !== "dnd5e") {
      throw new ValidationError("Unsupported system.");
    }
    const { campaignId, sourceId, targetIds } = req.query;
    // The source is always stated, so a client that lost it cannot pass for one choosing none.
    if (typeof sourceId !== "string") throw new ValidationError("Invalid source");
    if (typeof targetIds !== "string") throw new ValidationError("Invalid targets");
    const targets = targetIds.split(",").map(id => parseInstanceId(id, "targets"));
    if (targets.length > MAX_DAMAGE_RECIPIENTS || new Set(targets).size !== targets.length) {
      throw new ValidationError(`Choose up to ${MAX_DAMAGE_RECIPIENTS} distinct targets`);
    }
    res.status(200).json(await damagePreviewService.readDamagePreview({
      user: (req as AuthRequest).userSession!.userDb,
      campaignId: parseId(campaignId, "campaign ID"),
      encounterId: parseId(req.params.id, "encounter ID"),
      sourceId: sourceId === "none" ? null : parseInstanceId(sourceId, "source"),
      targetIds: targets,
    }));
  } catch (error) {
    next(error);
  }
}

function boardRequest(req: Request) {
  if (req.params.system !== "dnd5e") throw new ValidationError("Unsupported system.");
  return {
    user: (req as AuthRequest).userSession!.userDb,
    campaignId: parseId(req.query.campaignId, "campaign ID"),
    encounterId: parseId(req.params.id, "encounter ID"),
  };
}

async function getRosterArmor(req: Request, res: Response, next: NextFunction) {
  try {
    res.status(200).json(await boardSheetsService.readArmor(boardRequest(req)));
  } catch (error) {
    next(error);
  }
}

async function getReactions(req: Request, res: Response, next: NextFunction) {
  try {
    res.status(200).json(await boardSheetsService.readReactions(boardRequest(req)));
  } catch (error) {
    next(error);
  }
}

async function getAllEncounterSummaries(
  req: Request,
  res: Response,
  next: NextFunction
){
  const { system } = req.params as { system?: string };

  try {
    if (!isSupportedSystem(system)) {
      throw new ValidationError("Unsupported system.");
    }

    const campaignId = parseId(req.query.campaignId, "campaign ID");
    const user = (req as AuthRequest).userSession!.userDb;

    let encounterSummaries;
    
    switch (system) {
      case "dnd5e": {
        const encounterRecords = await encounterService.getCampaignEncountersBySystem(user, campaignId, system);
        encounterSummaries = encounterRecords.map(dnd5eEncounterDbToDomainSummary);
        break;
      }
      default:
        throw new ValidationError("Unsupported system.");
    }

    res.status(200).json({ encounters: encounterSummaries });
  } catch (error) {
    next(error);
  }
}

async function updateEncounter(
  req: Request,
  res: Response,
  next: NextFunction
) {
  // Expected body: { data: Partial<Omit<DnD5eEncounterDetails, 'id' | 'system' | 'campaignId' | 'createdAt'>> }
  const { id, system } = req.params;

  try {
    if (!isSupportedSystem(system)) {
      throw new ValidationError("Unsupported system.");
    }
    const encounterId = parseId(id, "encounter ID");

    let formattedData;
    switch (system) {
      case "dnd5e":
        formattedData = dnd5eEncounterToUpdateDb(parseEncounterUpdate(req.body?.data));
        break;
      default:
        throw new ValidationError("Unsupported system.");
    }

    const result = await encounterService.updateEncounter(encounterId, formattedData);
    res.status(200).json(result);
    
  } catch (error) {
    next(error);
  }
}

async function deleteEncounter(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const { id } = req.params;

  try {
    const { review } = req.body ?? {};
    if (req.params.system !== "dnd5e" || typeof review !== "string" || !/^[a-f0-9]{64}$/.test(review)) {
      throw new ValidationError("Review the encounter before deleting it.");
    }
    const { campaignId } = await encounterService.deleteEncounter(parseId(id, "encounter ID"), {
      campaignId: parseId(req.body.campaignId, "campaign ID"), review,
    });
    notifyEncounterDeleted(Number(id), campaignId);
    res.status(200).json({ success: true });
    
  } catch (error) {
    next(error);
  }
}


export default {
  insertEncounter,
  getEncounterDetails,
  getOpeningHp,
  getLifecycleReview,
  getDuplicateReview,
  duplicateEncounter,
  getDamagePreview,
  getReactions,
  getRosterArmor,
  getAllEncounterSummaries,
  updateEncounter,
  deleteEncounter,
};
