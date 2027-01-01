import { validCatalogPatch } from "shared/domain/encounters/dnd5e/catalog.js";
import { Request, Response, NextFunction } from "express";
import entityService from "./entityService.js";
import { NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import { parseEntityId, parseId } from "src/api/requestParams.js";
import { isSupportedSystem } from "shared/domain/encounters/coreEncounter.js";
import {
  validateDnD5eEntityWrite,
  validateEntityResolve,
  ENTITY_LIMITS,
  type CreateEntityResponse,
  type DuplicateEntityBody,
  type EntityOfficialResult,
  type EntityScopeResult,
} from "shared/domain/encounters/dnd5e/entityValidation.js";
import { validateCampaignsInput, validatePlacement, validateVisibilityInput } from "shared/domain/compendiumScope.js";
import type { EntityResolveResult } from "shared/domain/dnd5e/references.js";
import type { AuthRequest } from "src/middleware/userAuth.js";
import { readDuplicateBody, viewerOf } from "../compendiumRequest.js";
import { validateExpectedRevision, validateInventory, validateInventoryAppend } from "shared/domain/encounters/dnd5e/inventory.js";
import {
  playerCharacterTemplate,
  validatePlayerCharacter,
  type PlayerCharacterInput,
  type PlayerCharacterResponse,
} from "shared/domain/encounters/dnd5e/playerCharacter.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEntityDB } from "src/api/compendium/entities/dnd5e/types.js";
import { notifyEntityTemplateUpdated } from "src/socket/namespaces/encounters/encounterBroadcasts.js";
import { notifyPcSheetChanged } from "src/api/pcSheets/pcSheetChanges.js";
import { withPassivePerceptionState } from "src/api/pcSheets/passivePerceptionState.js";
import {
  dnd5eEntityToWriteDb,
  dnd5eEntitySummaryDbToDomain,
  dnd5eEntityIdentity,
  dnd5eEntityDbToDomain, gmEntity, playerTemplate,
  dnd5eEntityDbToReference,
} from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";

/** A whole entity in a GM's answer, as an editor draft opens from it or continues from it. `campaignId`: the request's. */
async function gmAnswer(entity: DnD5eEntityDB, campaignId: number | null): Promise<DnD5eEntityDetails> {
  return (await withPassivePerceptionState([gmEntity(entity)], campaignId))[0]!;
}

/**
 * GET /entities/:id. Scoped requests check campaign availability. GMs read whole templates and may
 * also read unscoped by ID. Players read the reference sheet of a visible entity.
 */
async function getEntityById(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const { id, system } = req.params as { id: string; system?: string };

  try {
    const entityId = parseEntityId(id);
    if (!isSupportedSystem(system)) {
      throw new ValidationError("Unsupported system.");
    }

    const user = (req as AuthRequest).userSession!.userDb;
    const viewer = user.is_gm && req.query.campaignId === undefined ? undefined : await viewerOf(req);
    const entity = viewer
      ? await entityService.getBrowsableEntity(system, viewer, entityId)
      : await entityService.getEntityById(system, entityId);
    // A soft-deleted entity keeps its ID for encounter snapshots, but a read by ID no longer finds it.
    if (entity.deleted_at) throw new NotFoundError("Entity not found");
    res.status(200).json({ entity: user.is_gm ? await gmAnswer(entity, viewer?.campaignId ?? null) : dnd5eEntityDbToReference(entity) });
  } catch (error) {
    next(error);
  }
}

async function getEntitiesByIds(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const { system } = req.params as { system?: string };
  const entityIds: unknown = req.body?.entityIds;

  try {
    if (!Array.isArray(entityIds) || entityIds.length === 0 || entityIds.length > 100 ||
        !entityIds.every((id: unknown) => typeof id === "number" && Number.isSafeInteger(id) && id > 0)) {
      throw new ValidationError("entityIds must contain 1 to 100 positive safe-integer IDs");
    }
    
    if (!isSupportedSystem(system)) {
      throw new ValidationError("Unsupported system.");
    }
    
    const { userDb } = (req as AuthRequest).userSession!;
    const entities = await entityService.getBoardTemplates(system, userDb, [...new Set<number>(entityIds)]);
    
    // Transform DB format to domain format
    let transformedEntities;
    switch (system) {
      case 'dnd5e':
        transformedEntities = userDb.is_gm
          ? await withPassivePerceptionState(entities.map(gmEntity), null) : entities.map(playerTemplate);
        break;
      default:
        throw new ValidationError("Unsupported system.");
    }
    
    res.status(200).json({ entities: transformedEntities });
    
  } catch (error) {
    next(error);
  }
}

async function getEntitySummaries(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const { system } = req.params as { system?: string };

  try {
    if (!isSupportedSystem(system)) {
      throw new ValidationError("Unsupported system.");
    }
    
    const viewer = await viewerOf(req);
    const summaries = await entityService.getEntitySummaries(system, viewer);
    const transformedSummaries = summaries.map(summary => dnd5eEntitySummaryDbToDomain(summary, viewer));
    
    res.status(200).json({ entities: transformedSummaries });
    
  } catch (error) {
    next(error);
  }
}

/** POST /entities/resolve?campaignId=: the entity each reference names, or null (see EntityResolveResult). */
async function resolveEntities(req: Request, res: Response, next: NextFunction) {
  const { system } = req.params as { system?: string };

  try {
    if (!isSupportedSystem(system)) {
      throw new ValidationError("Unsupported system.");
    }
    const viewer = await viewerOf(req);
    const request = validateEntityResolve(req.body);
    if (!request.ok) throw new ValidationError("Invalid references.", request.issues);
    const resolved = await entityService.resolveEntities(system, viewer, request.value.refs);
    const answer: EntityResolveResult = {
      results: resolved.map(({ ref, row }) => ({ ref, entity: row && dnd5eEntityIdentity(row, viewer) })),
    };
    res.status(200).json(answer);
  } catch (error) {
    next(error);
  }
}

/** GET /entities/mine?campaignId=: the signed-in user's characters in the campaign's party, as summaries. */
async function getMyEntitySummaries(req: Request, res: Response, next: NextFunction) {
  const { system } = req.params as { system?: string };

  try {
    if (!isSupportedSystem(system)) {
      throw new ValidationError("Unsupported system.");
    }
    const user = (req as AuthRequest).userSession!.userDb;
    const campaignId = parseId(req.query.campaignId, "campaign ID");
    const summaries = await entityService.getPartyCharacterSummaries(system, user, campaignId);
    res.status(200).json({ entities: summaries.map(summary => dnd5eEntitySummaryDbToDomain(summary)) });
  } catch (error) {
    next(error);
  }
}

/** GET /entities/mine/:id?campaignId=: one of the signed-in user's characters in the campaign's party. */
async function getMyEntityById(req: Request, res: Response, next: NextFunction) {
  const { id, system } = req.params as { id: string; system?: string };

  try {
    const entityId = Number(id);
    if (!Number.isSafeInteger(entityId) || entityId <= 0) {
      throw new ValidationError("Entity ID must be a positive integer");
    }
    if (!isSupportedSystem(system)) {
      throw new ValidationError("Unsupported system.");
    }
    const user = (req as AuthRequest).userSession!.userDb;
    const campaignId = parseId(req.query.campaignId, "campaign ID");
    const entity = await entityService.getPartyCharacter(system, user, campaignId, entityId);
    res.status(200).json({ entity: dnd5eEntityDbToDomain(entity) });
  } catch (error) {
    next(error);
  }
}

function validatedPlayerCharacter(body: unknown): PlayerCharacterInput {
  const result = validatePlayerCharacter(body);
  if (!result.ok) throw new ValidationError("Invalid character data.", result.issues);
  return result.value;
}

/** POST /entities/mine?campaignId=: a new character of the signed-in user in the campaign's party. */
async function createMyEntity(req: Request, res: Response, next: NextFunction) {
  const { system } = req.params as { system?: string };

  try {
    if (!isSupportedSystem(system)) {
      throw new ValidationError("Unsupported system.");
    }
    const input = validatedPlayerCharacter(req.body);
    const user = (req as AuthRequest).userSession!.userDb;
    const campaignId = parseId(req.query.campaignId, "campaign ID");
    const template = dnd5eEntityToWriteDb(playerCharacterTemplate(input));
    const entityId = await entityService.createPartyCharacter(system, user, campaignId, template);
    const entity = await entityService.getPartyCharacter(system, user, campaignId, entityId);
    const answer: PlayerCharacterResponse = { entity: dnd5eEntityDbToDomain(entity) };
    res.status(201).json(answer);
  } catch (error) {
    next(error);
  }
}

/**
 * GET /entities/:id/inventory: GMs for PCs and featured NPCs; players for their characters in the
 * party of `?campaignId=`. A GM may omit it for the shared-library projection.
 */
async function getEntityInventory(req: Request, res: Response, next: NextFunction) {
  const { id, system } = req.params as { id: string; system?: string };

  try {
    const entityId = parseEntityId(id);
    if (!isSupportedSystem(system)) {
      throw new ValidationError("Unsupported system.");
    }
    const user = (req as AuthRequest).userSession!.userDb;
    const inventory = await entityService.getInventory(system, user, entityId, inventoryCampaign(req));
    res.status(200).json(inventory);
  } catch (error) {
    next(error);
  }
}

const inventoryCampaign = (req: Request): number | null =>
  req.query.campaignId === undefined ? null : parseId(req.query.campaignId, "campaign ID");

// Runs a shared validator, turning its Error into a 400.
function validated<T>(validate: () => T): T {
  try { return validate(); }
  catch (error) { throw new ValidationError((error as Error).message); }
}

/**
 * PUT /entities/:id/inventory (GM): replace the whole list.
 * Body: { items, expectedRevision? }. Response: { items, revision }; a stale expectedRevision is a 409
 * whose body also carries the stored { items, revision }. Project links in `?campaignId=`.
 */
async function replaceEntityInventory(req: Request, res: Response, next: NextFunction) {
  const { id, system } = req.params as { id: string; system?: string };
  const body: unknown = req.body;

  try {
    const entityId = parseEntityId(id);
    if (!isSupportedSystem(system)) {
      throw new ValidationError("Unsupported system.");
    }
    if (typeof body !== "object" || body === null || !("items" in body)) {
      throw new ValidationError("items is required");
    }
    switch (system) {
      case "dnd5e": {
        const items = validated(() => validateInventory(body.items));
        const expectedRevision = validated(() =>
          validateExpectedRevision("expectedRevision" in body ? body.expectedRevision : undefined));
        const user = (req as AuthRequest).userSession!.userDb;
        const saved = await entityService.replaceInventory(system, entityId, items, expectedRevision, user, inventoryCampaign(req));
        // Carried items change a character's stat block, which open boards show.
        notifyEntityTemplateUpdated(entityId);
        res.status(200).json(saved);
        break;
      }
      default:
        throw new ValidationError("Unsupported system.");
    }
  } catch (error) {
    next(error);
  }
}

/**
 * POST /entities/:id/inventory/items (GM): append one catalog item to the latest list.
 * Body: { itemId, quantity, name?, notes? }. Response 201: the whole inventory projected in `?campaignId=`.
 */
async function appendEntityInventoryItem(req: Request, res: Response, next: NextFunction) {
  const { id, system } = req.params as { id: string; system?: string };

  try {
    const entityId = parseEntityId(id);
    switch (system) {
      case "dnd5e": {
        const append = validated(() => validateInventoryAppend(req.body));
        const user = (req as AuthRequest).userSession!.userDb;
        const saved = await entityService.appendInventoryItem(system, entityId, append, user, inventoryCampaign(req));
        notifyEntityTemplateUpdated(entityId);
        res.status(201).json(saved);
        break;
      }
      default:
        throw new ValidationError("Unsupported system.");
    }
  } catch (error) {
    next(error);
  }
}

/** A CreateEntityBody, validated: the template to write and where it lives. */
async function readCreateBody(body: unknown) {
  const fields = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
  const result = validateDnD5eEntityWrite(fields.data, "create", await entityService.entityVocabulary());
  if (!result.ok) throw new ValidationError("Invalid entity data.", result.issues);
  const placement = validatePlacement(fields.placement);
  if (!placement.ok) throw new ValidationError(placement.error);
  return { data: dnd5eEntityToWriteDb(result.value), placement: placement.value };
}

async function insertEntity(req: Request, res: Response, next: NextFunction) {
  const { system } = req.params as { system?: string };

  try {
    if (!isSupportedSystem(system)) {
      throw new ValidationError("Unsupported system.");
    }

    const viewer = await viewerOf(req);
    const { data, placement } = await readCreateBody(req.body);
    const { insertId, summary } = await entityService.insertEntity(system, data, placement, viewer);
    const entity = await entityService.getEntityById(system, insertId);
    const answer: CreateEntityResponse = {
      insertId,
      entity: await gmAnswer(entity, viewer.campaignId),
      summary: dnd5eEntitySummaryDbToDomain(summary, viewer),
    };
    res.status(201).json(answer);
  } catch (error) {
    next(error);
  }
}

async function updateEntity(req: Request, res: Response, next: NextFunction) {
  const { id, system } = req.params as { id: string; system?: string };

  try {
    const entityId = parseEntityId(id);
    if (!isSupportedSystem(system)) {
      throw new ValidationError("Unsupported system.");
    }

    const result = validateDnD5eEntityWrite(req.body?.data, "update", await entityService.entityVocabulary());
    if (!result.ok) throw new ValidationError("Invalid entity data.", result.issues);

    const viewer = await viewerOf(req);
    const { entity, renamed } = await entityService.updateEntity(system, entityId, dnd5eEntityToWriteDb(result.value), viewer);
    notifyEntityTemplateUpdated(entityId);
    notifyPcSheetChanged(entityId);
    res.status(200).json({ entity: await gmAnswer(entity, viewer.campaignId), renamed });
  } catch (error) {
    next(error);
  }
}

/** GET /entities/:id/official?campaignId= (GM): the upstream version as the PUT body takes it. 409 for homebrew. */
async function getOfficialEntity(req: Request, res: Response, next: NextFunction) {
  const { id, system } = req.params as { id: string; system?: string };
  try {
    const entityId = parseEntityId(id);
    if (!isSupportedSystem(system)) throw new ValidationError("Unsupported system.");
    const official = await entityService.getOfficialEntity(system, entityId, await viewerOf(req));
    const answer: EntityOfficialResult = { official };
    res.status(200).json(answer);
  } catch (error) {
    next(error);
  }
}

/** POST /entities/:id/reset?campaignId= (GM): restore the official version; answers the entity. 409 for homebrew. */
async function resetEntity(req: Request, res: Response, next: NextFunction) {
  const { id, system } = req.params as { id: string; system?: string };
  try {
    const entityId = parseEntityId(id);
    if (!isSupportedSystem(system)) throw new ValidationError("Unsupported system.");
    const viewer = await viewerOf(req);
    const { entity, renamed } = await entityService.resetEntity(system, entityId, viewer);
    notifyEntityTemplateUpdated(entityId);
    res.status(200).json({ entity: await gmAnswer(entity, viewer.campaignId), renamed });
  } catch (error) {
    next(error);
  }
}

/** POST /entities/:id/duplicate?campaignId= (GM): body DuplicateEntityRequest; 201 with the new entity and its summary. */
async function duplicateEntity(req: Request, res: Response, next: NextFunction) {
  const { id, system } = req.params as { id: string; system?: string };
  try {
    const entityId = parseEntityId(id);
    if (!isSupportedSystem(system)) throw new ValidationError("Unsupported system.");
    const viewer = await viewerOf(req);
    const body: unknown = req.body;
    let created;
    if (typeof body === "object" && body !== null && "data" in body) {
      const { data, placement } = await readCreateBody(body);
      created = await entityService.insertEntity(system, data, placement, viewer, entityId);
    } else {
      created = await entityService.duplicateEntity(system, entityId, validateDuplicateBody(body), viewer);
    }
    const { insertId, summary } = created;
    const entity = await entityService.getEntityById(system, insertId);
    const answer: CreateEntityResponse = {
      insertId,
      entity: await gmAnswer(entity, viewer.campaignId),
      summary: dnd5eEntitySummaryDbToDomain(summary, viewer),
    };
    res.status(201).json(answer);
  } catch (error) {
    next(error);
  }
}

function validateDuplicateBody(body: unknown): DuplicateEntityBody {
  return readDuplicateBody(body, ENTITY_LIMITS);
}

async function setEntityControllers(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const { id, system } = req.params as { id: string; system?: string };
  const { userIds } = req.body as { userIds?: unknown };

  try {
    const entityId = Number(id);
    if (!Number.isInteger(entityId) || entityId <= 0) {
      throw new ValidationError("Entity ID is required");
    }
    if (!isSupportedSystem(system)) {
      throw new ValidationError("Unsupported system.");
    }
    if (!Array.isArray(userIds) || !userIds.every((userId) => Number.isInteger(userId) && userId > 0)) {
      throw new ValidationError("userIds must be an array of user IDs");
    }

    const assignment = await entityService.setEntityControllers(entityId, userIds as number[]);
    notifyEntityTemplateUpdated(entityId);
    res.status(200).json(assignment);
  } catch (error) {
    next(error);
  }
}

async function deleteEntity(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const { id, system } = req.params as { id: string; system?: string };

  try {
    const entityId = parseEntityId(id);
    if (!isSupportedSystem(system)) {
      throw new ValidationError("Unsupported system.");
    }
    const viewer = await viewerOf(req);
    const result = await entityService.deleteEntity(entityId, viewer);
    res.status(200).json({ success: result });
    
  } catch (error) {
    next(error);
  }
}

/** PUT /entities/:id/visibility?campaignId= (GM): see CompendiumVisibilityInput. Answers EntityScopeResult. */
async function setEntityVisibility(req: Request, res: Response, next: NextFunction) {
  const { id, system } = req.params as { id: string; system?: string };
  try {
    const entityId = parseEntityId(id);
    if (!isSupportedSystem(system)) throw new ValidationError("Unsupported system.");
    const viewer = await viewerOf(req);
    const change = validateVisibilityInput(req.body);
    if (!change.ok) throw new ValidationError(change.error);
    const summary = await entityService.setEntityVisibility(system, entityId, change.value, viewer);
    const answer: EntityScopeResult = { entity: dnd5eEntitySummaryDbToDomain(summary, viewer) };
    res.status(200).json(answer);
  } catch (error) {
    next(error);
  }
}

/**
 * PUT /entities/:id/campaigns?campaignId= (GM): see CompendiumCampaignsInput. Answers
 * EntityScopeResult, whose entity is null once the read's campaign no longer has it.
 */
async function setEntityCampaigns(req: Request, res: Response, next: NextFunction) {
  const { id, system } = req.params as { id: string; system?: string };
  try {
    const entityId = parseEntityId(id);
    if (!isSupportedSystem(system)) throw new ValidationError("Unsupported system.");
    const viewer = await viewerOf(req);
    const change = validateCampaignsInput(req.body);
    if (!change.ok) throw new ValidationError(change.error);
    const summary = await entityService.setEntityCampaigns(system, entityId, change.value, viewer);
    const answer: EntityScopeResult = { entity: summary ? dnd5eEntitySummaryDbToDomain(summary, viewer) : null };
    res.status(200).json(answer);
  } catch (error) {
    next(error);
  }
}

async function patchCatalog(req: Request, res: Response, next: NextFunction) {
  try {
    if (req.params.system !== "dnd5e") throw new ValidationError("Unsupported system.");
    const id = parseEntityId(String(req.params.id));
    const png = Buffer.isBuffer(req.body) ? req.body : undefined;
    const patch: unknown = png
      ? { expectedRevision: Number(req.query.revision), icon: null }
      : req.body;
    if (!validCatalogPatch(patch) || (png && !req.query.revision)) throw new ValidationError("Invalid icon, tactical roles or revision.");
    const viewer = await viewerOf(req);
    const entity = await entityService.patchCatalog(id, viewer, patch, png);
    notifyEntityTemplateUpdated(id);
    res.json({ entity: await gmAnswer(entity, viewer.campaignId) });
  } catch (error) { next(error); }
}

async function getIcon(req: Request, res: Response, next: NextFunction) {
  try {
    if (req.params.system !== "dnd5e") throw new ValidationError("Unsupported system.");
    const data = await entityService.getIcon(String(req.params.key));
    res.set("Cache-Control", "private, no-store").type("image/png").send(data);
  } catch (error) { next(error); }
}

export default {
  patchCatalog, getIcon,
  setEntityVisibility,
  setEntityCampaigns,
  getEntityById,
  getEntitiesByIds,
  getEntitySummaries,
  resolveEntities,
  getMyEntitySummaries,
  getMyEntityById,
  createMyEntity,
  getEntityInventory,
  replaceEntityInventory,
  appendEntityInventoryItem,
  insertEntity,
  updateEntity,
  getOfficialEntity,
  resetEntity,
  duplicateEntity,
  setEntityControllers,
  deleteEntity
};
