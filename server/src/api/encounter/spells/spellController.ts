import { Request, Response, NextFunction } from "express";
import spellService from "./spellService.js";
import { ValidationError } from "../../HttpErrors.js";
import type { AuthRequest } from "src/middleware/userAuth.js";
import { isCompendiumId, validateCampaignsInput, validatePlacement, validateVisibilityInput } from "shared/domain/compendiumScope.js";
import { validateSpellInput, type SpellCampaignsResult, type SpellCastersResult, type SpellInput } from "shared/domain/dnd5e/spell.js";
import {
  spellDbToDomain,
  spellDbToSummary,
} from "src/utils/format-transformers/encounter-transformers/dnd5e/spell-transformer.js";
import type { SpellViewer } from "./types.js";

/**
 * Every route reads in the campaign `?campaignId=` names (see shared/domain/compendiumScope.ts).
 * Players must give one they belong to; a GM without one reads the shared library.
 */
async function viewerOf(req: Request): Promise<SpellViewer> {
  const user = (req as AuthRequest).userSession!.userDb;
  const raw = req.query.campaignId;
  if (raw === undefined) return spellService.viewerFor(user, null);
  const id = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!isCompendiumId(id)) throw new ValidationError("campaignId must be a campaign ID.");
  return spellService.viewerFor(user, id);
}

function readSpellId(req: Request): number {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new ValidationError("Spell ID must be a positive integer");
  return id;
}

async function getAllSpells(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const spells = await spellService.getAllSpells(viewer);
    res.status(200).json({ spells: spells.map(({ spell, tags }) => spellDbToSummary(spell, tags, viewer)) });
  } catch (err) {
    next(err);
  }
}

async function getSpellById(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const { spell, tags } = await spellService.getSpellById(readSpellId(req), viewer);
    res.status(200).json({ spell: spellDbToDomain(spell, tags, viewer) });
  } catch (err) {
    next(err);
  }
}

async function getSpellCasters(req: Request, res: Response, next: NextFunction) {
  try {
    const scope = req.query.scope ?? "campaign";
    if (scope !== "campaign" && scope !== "affected") {
      throw new ValidationError("Caster scope must be campaign or affected.");
    }
    const viewer = await viewerOf(req);
    const entities = await spellService.getSpellCasters(readSpellId(req), viewer, scope);
    const result: SpellCastersResult = { entities };
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

function readSpellInput(req: Request): SpellInput {
  const validated = validateSpellInput(req.body);
  if (!validated.ok) throw new ValidationError("Invalid spell data.", validated.issues);
  return validated.value;
}

async function createSpell(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const body: unknown = req.body;
    const placement = validatePlacement(typeof body === "object" && body !== null && "placement" in body ? body.placement : undefined);
    if (!placement.ok) throw new ValidationError(placement.error);
    const { spell, tags } = await spellService.createSpell(readSpellInput(req), placement.value, viewer);
    res.status(201).json({ spell: spellDbToDomain(spell, tags, viewer) });
  } catch (err) {
    next(err);
  }
}

async function updateSpell(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const id = readSpellId(req);
    const { spell, tags } = await spellService.updateSpell(id, readSpellInput(req), viewer);
    res.status(200).json({ spell: spellDbToDomain(spell, tags, viewer) });
  } catch (err) {
    next(err);
  }
}

async function setSpellVisibility(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const id = readSpellId(req);
    const change = validateVisibilityInput(req.body);
    if (!change.ok) throw new ValidationError(change.error);
    const { spell, tags } = await spellService.setSpellVisibility(id, change.value, viewer);
    res.status(200).json({ spell: spellDbToDomain(spell, tags, viewer) });
  } catch (err) {
    next(err);
  }
}

async function setSpellCampaigns(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const id = readSpellId(req);
    const change = validateCampaignsInput(req.body);
    if (!change.ok) throw new ValidationError(change.error);
    const saved = await spellService.setSpellCampaigns(id, change.value, viewer);
    const result: SpellCampaignsResult = { spell: saved ? spellDbToDomain(saved.spell, saved.tags, viewer) : null };
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function deleteSpell(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    await spellService.deleteSpell(readSpellId(req), viewer);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
}

export default {
  getAllSpells,
  getSpellById,
  getSpellCasters,
  createSpell,
  updateSpell,
  setSpellVisibility,
  setSpellCampaigns,
  deleteSpell,
};
